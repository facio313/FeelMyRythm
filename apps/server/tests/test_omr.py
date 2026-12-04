from __future__ import annotations

import time
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from app.omr import OmrDraftResult, _measure_layouts, _regions_from_layouts

from .conftest import auth


def test_sparse_recognized_part_preserves_missing_bars_on_the_correct_page() -> None:
    source = (Path(__file__).parent / "fixtures/musicxml/sparse-parts.musicxml").read_bytes()
    warnings: list[str] = []
    assert _measure_layouts(source, warnings) == [(1, 0), (2, 0), (2, 1)]
    assert any("P1: 1마디" in message for message in warnings)


class FakeOmrProcessor:
    def process(self, source: Path, output_dir: Path) -> OmrDraftResult:
        del output_dir
        assert source.read_bytes().startswith(b"%PDF")
        return OmrDraftResult(
            regions=[
                {
                    "page": 1,
                    "measureNumber": 1,
                    "rect": {"x": 0.05, "y": 0.1, "w": 0.4, "h": 0.12},
                },
                {
                    "page": 1,
                    "measureNumber": 2,
                    "rect": {"x": 0.46, "y": 0.1, "w": 0.49, "h": 0.12},
                },
            ],
            warnings=["best effort"],
            music_xml=b'<score-partwise><part id="P1"><measure number="1"/></part></score-partwise>',
        )


def _upload_pdf(client: TestClient, ensemble: dict[str, Any]) -> dict[str, Any]:
    headers = auth(ensemble["leader"]["accessToken"])
    repertoire_id = ensemble["repertoire"]["id"]
    payload = b"%PDF-1.7\nomr"
    target = client.post(
        f"/api/repertoire/{repertoire_id}/scores/presign",
        headers=headers,
        json={
            "filename": "omr.pdf",
            "contentType": "application/pdf",
            "sizeBytes": len(payload),
            "kind": "full",
            "instrument": "",
        },
    ).json()
    assert client.put(target["uploadUrl"], content=payload, headers=target["headers"]).status_code == 204
    completed = client.post(
        f"/api/scores/{target['scoreId']}/complete",
        headers=headers,
        json={"sizeBytes": len(payload)},
    )
    assert completed.status_code == 200, completed.text
    return completed.json()


def _wait_for_job(client: TestClient, job_id: str, token: str) -> dict[str, Any]:
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        response = client.get(f"/api/omr-drafts/{job_id}", headers=auth(token))
        assert response.status_code == 200, response.text
        job = response.json()
        if job["status"] in {"succeeded", "failed"}:
            return job
        time.sleep(0.01)
    raise AssertionError("OMR job did not finish")


def test_omr_job_is_persistent_permission_checked_and_revision_guarded(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    score = _upload_pdf(client, ensemble)
    leader_token = ensemble["leader"]["accessToken"]
    member_token = ensemble["member"]["accessToken"]
    client.app.state.omr_drafts.processor = FakeOmrProcessor()

    denied = client.post(
        f"/api/scores/{score['id']}/omr-drafts",
        headers=auth(member_token),
        json={"expectedMeasureMapRevision": 0},
    )
    assert denied.status_code == 403

    created = client.post(
        f"/api/scores/{score['id']}/omr-drafts",
        headers=auth(leader_token),
        json={"expectedMeasureMapRevision": 0},
    )
    assert created.status_code == 202, created.text
    finished = _wait_for_job(client, created.json()["id"], member_token)
    assert finished["status"] == "succeeded"
    assert finished["expectedMeasureMapRevision"] == 0
    assert [region["measureNumber"] for region in finished["regions"]] == [1, 2]
    assert finished["warnings"] == ["best effort"]

    saved = client.put(
        f"/api/scores/{score['id']}/measure-map",
        headers=auth(leader_token),
        json={
            "expectedRevision": finished["expectedMeasureMapRevision"],
            "measureNumberOffset": 0,
            "regions": finished["regions"],
        },
    )
    assert saved.status_code == 200, saved.text
    stale = client.post(
        f"/api/scores/{score['id']}/omr-drafts",
        headers=auth(leader_token),
        json={"expectedMeasureMapRevision": 0},
    )
    assert stale.status_code == 409
    assert stale.json()["detail"]["actualRevision"] == 1


def test_recognized_notes_remain_private_until_approved_and_survive_another_draft(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    score = _upload_pdf(client, ensemble)
    owner = ensemble["leader"]["accessToken"]
    member = ensemble["member"]["accessToken"]
    path = f"/api/scores/{score['id']}"
    client.app.state.omr_drafts.processor = FakeOmrProcessor()

    def recognize() -> str:
        response = client.post(
            f"{path}/omr-drafts", headers=auth(owner), json={"expectedMeasureMapRevision": 0}
        )
        job = _wait_for_job(client, response.json()["id"], owner)
        assert job["status"] == "succeeded"
        return str(job["id"])

    def publish(job_id: str | None, previous: str | None, token: str = owner) -> int:
        return client.put(
            f"{path}/accompaniment",
            headers=auth(token),
            json={"draftJobId": job_id, "expectedApprovedJobId": previous},
        ).status_code

    def read(token: str, draft: str | None = None):
        return client.get(
            f"{path}/accompaniment", headers=auth(token), params={"draftJobId": draft} if draft else {}
        )

    first = recognize()
    assert read(member).json() is None
    assert client.get(f"{path}/accompaniment/status", headers=auth(member)).json() == {
        "draftJobId": None,
        "approvedJobId": None,
    }
    assert client.get(f"{path}/accompaniment/status", headers=auth(owner)).json()["draftJobId"] == first
    assert read(member, first).status_code == 403
    assert read(owner, first).json()["musicXml"].startswith("<score-partwise>")
    assert publish(first, None, member) == 403
    assert publish(first, None) == 204
    assert publish(first, None) == 204
    assert read(member).json()["jobId"] == first
    second = recognize()
    assert read(owner, first).status_code == 404
    assert read(member).json()["jobId"] == first
    assert publish(second, None) == 409
    assert publish(second, first) == 204
    assert publish(None, first) == 409
    assert publish(None, second) == 204
    assert read(member).json() is None
    assert publish(second, None) == 204
    assert client.delete(path, headers=auth(owner)).status_code == 204
    assert read(member).status_code == 404


def test_musicxml_system_breaks_become_normalized_page_regions() -> None:
    layouts = _measure_layouts(
        b"""<?xml version='1.0'?>
        <score-partwise>
          <part id='P1'>
            <measure number='1'/>
            <measure number='2'/>
            <measure number='3'><print new-system='yes'/></measure>
            <measure number='4'><print new-page='yes'/></measure>
          </part>
        </score-partwise>"""
    )
    assert layouts == [(1, 0), (1, 0), (1, 1), (2, 0)]
    regions = _regions_from_layouts(layouts)
    assert [region["page"] for region in regions] == [1, 1, 1, 2]
    assert [region["measureNumber"] for region in regions] == [1, 2, 3, 4]
    for region in regions:
        rect = region["rect"]
        assert isinstance(rect, dict)
        assert 0 <= float(rect["x"]) < 1
        assert 0 <= float(rect["y"]) < 1
        assert float(rect["x"]) + float(rect["w"]) <= 1
        assert float(rect["y"]) + float(rect["h"]) <= 1


def test_preserves_detected_staff_coordinates_and_omits_worker_paths(tmp_path: Path) -> None:
    import zipfile

    from app.omr import _accompaniment_xml, _read_score_root
    from app.omr_geometry import read_book_regions
    from app.schemas import MeasureRegion

    book = tmp_path / "two-pages.omr"
    sheet = """<sheet><picture width="1000" height="2000"/><scale><interline main="10"/></scale>
    <page><system><stack left="100" right="700"><slot time-offset="0" x-offset="70"/>
    <slot time-offset="3/8" x-offset="510"/></stack><part><staff><lines>
    <line><point x="100" y="160"/><point x="700" y="162"/></line>
    <line><point x="100" y="205"/><point x="700" y="207"/></line>
    </lines></staff></part></system></page></sheet>"""
    with zipfile.ZipFile(book, "w") as archive:
        for page in (1, 2):
            archive.writestr(f"sheet#{page}/sheet#{page}.xml", sheet)
    regions = read_book_regions(book, [(1, 0), (2, 0)])
    assert regions is not None
    first, second = (MeasureRegion.model_validate(row) for row in regions)
    assert (first.page, first.measure_number, second.page, second.measure_number) == (1, 1, 2, 2)
    assert (first.rect.x, first.rect.y, first.rect.w) == (0.1, 0.075, 0.6)
    assert [(col.quarters, col.x) for col in first.note_columns] == [(0.0, 0.17), (1.5, 0.61)]
    assert read_book_regions(book, [(1, 0), (1, 1)]) is None

    root = _read_score_root(
        b"<score-partwise><identification><source>/worker/score.pdf</source><miscellaneous>"
        b'<miscellaneous-field name="source-file">/worker/score.pdf</miscellaneous-field>'
        b'</miscellaneous></identification><part id="P1"><measure/></part></score-partwise>'
    )
    notes = _accompaniment_xml(root)
    assert notes and b"/worker/" not in notes and b'part id="P1"' in notes
