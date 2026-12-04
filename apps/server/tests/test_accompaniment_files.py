from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.accompaniment_file import pack_companion_file
from app.models import OmrDraftJob, Score, ScoreAccompaniment
from app.omr import OmrDraftResult
from app.omr_review import MAX_XML

from .conftest import auth, tempo_map
from .test_omr import FakeOmrProcessor, _wait_for_job
from .test_scores_logs_musicxml import _uploaded_score

MIME = "application/vnd.recordare.musicxml+xml"
XML = """<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>피아노</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note></measure></part></score-partwise>"""
TIMEWISE = """<score-timewise version="4.0"><measure number="1"><part id="P1"><note><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration></note></part></measure></score-timewise>"""


def test_file_without_omr_is_pinned_per_version_and_permissions_are_rechecked(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    leader, owner, member, outsider = [
        auth(ensemble[role]["accessToken"]) for role in ("leader", "owner", "member", "outsider")
    ]
    score = _uploaded_score(client, ensemble)["id"]
    repertoire = ensemble["repertoire"]["id"]
    path = f"/api/scores/{score}/accompaniment"
    versions = f"/api/scores/{score}/practice-versions"

    def publish(headers: dict[str, str], text: str, name: str, expected: str | None = None):
        query = {"filename": name}
        if expected is not None:
            query["expectedApprovedJobId"] = expected
        return client.put(
            path + "/file", headers={**headers, "Content-Type": MIME}, params=query, content=text.encode()
        )

    assert publish({}, XML, "a.mxl").status_code == 401
    for role in [member, outsider]:
        assert publish(role, XML, "a.mxl").status_code == 403
    first = publish(leader, XML, "검토한 반주.musicmxl")
    assert first.status_code == 200, first.text
    first_id = first.json()["approvedJobId"]
    assert first.json()["draftJobId"] is None
    with client.app.state.database.session_factory() as db:
        assert db.get(OmrDraftJob, first_id) is None
        asset = db.get_one(ScoreAccompaniment, score)
        assert asset.draft_job_id is None and asset.draft_xml is None
    expected_file = {
        "jobId": first_id,
        "musicXml": XML,
        "sourceKind": "file",
        "fileName": "검토한 반주.musicmxl",
    }
    assert publish(leader, "<score-partwise/>", "bad.xml", first_id).status_code == 422
    download = client.get(f"/api/scores/{score}/download", headers=member)
    assert download.status_code == 200
    assert client.get(download.json()["url"]).content == b"%PDF-1.7\nscore-data"
    assert client.get(path, headers=member).json() == expected_file
    assert client.get(path, headers=outsider).status_code == 403
    assert client.get(path, headers=leader, params={"draftJobId": first_id}).status_code == 404
    assert (
        client.put(
            path, headers=leader, json={"draftJobId": first_id, "expectedApprovedJobId": first_id}
        ).status_code
        == 409
    )
    assert (
        client.put(
            f"/api/repertoire/{repertoire}/tempomap",
            headers=leader,
            json={"expectedRevision": 0, "data": tempo_map(repertoire, total_measures=4)},
        ).status_code
        == 200
    )
    v = client.post(
        versions,
        headers=leader,
        json={
            "name": "원래 반주",
            "tempoMapRevision": 1,
            "expectedMeasureMapId": None,
            "expectedMeasureMapRevision": 0,
            "startMeasure": 1,
            "withCountIn": True,
            "selectedPartIds": ["P1"],
            "approvedJobId": first_id,
        },
    )
    assert v.status_code == 201, v.text
    version = versions + "/" + v.json()["id"]
    assert publish(leader, TIMEWISE, "수정본.xml").status_code == 409
    second = publish(owner, TIMEWISE, "수정본.xml", first_id)
    assert second.status_code == 200, second.text
    second_id = second.json()["approvedJobId"]
    assert second_id != first_id
    assert client.get(path, headers=member).json()["fileName"] == "수정본.xml"
    assert client.get(version, headers=member).json()["accompaniment"] == expected_file
    assert (
        client.put(
            path, headers=owner, json={"draftJobId": None, "expectedApprovedJobId": first_id}
        ).status_code
        == 409
    )
    assert (
        client.put(
            path, headers=owner, json={"draftJobId": None, "expectedApprovedJobId": second_id}
        ).status_code
        == 204
    )
    assert client.get(path, headers=member).json() is None
    assert client.get(version, headers=member).json()["accompaniment"] is None
    assert client.delete(f"/api/scores/{score}", headers=owner).status_code == 204
    assert publish(leader, XML, "again.xml").status_code == 404


def test_file_validation_bounds_and_concurrent_approval(client: TestClient, ensemble: dict[str, Any]) -> None:
    leader = {**auth(ensemble["leader"]["accessToken"]), "Content-Type": MIME}
    score = _uploaded_score(client, ensemble)["id"]
    url = f"/api/scores/{score}/accompaniment/file"
    args = {"headers": leader, "params": {"filename": "검토본.mxl"}}
    for body in [
        b"",
        b"PK\x03\x04zip",
        b"<score-partwise/>",
        b"<svg/>",
        b"<score-timewise>",
        b"\xff",
        b'<!DOCTYPE x [<!ENTITY x "payload">]><score-partwise>&x;</score-partwise>',
    ]:
        assert client.put(url, **args, content=body).status_code == 422
    assert (
        client.put(
            url,
            headers={**leader, "Content-Type": "application/octet-stream"},
            params=args["params"],
            content=XML.encode(),
        ).status_code
        == 415
    )
    assert (
        client.put(url, headers=leader, params={"filename": "../wrong.xml"}, content=XML.encode()).status_code
        == 422
    )
    assert client.put(url, **args, content=(chunk for chunk in [b"x" * MAX_XML, b"x"])).status_code == 413
    assert client.put(url, **args, content=b"x" * (MAX_XML + 1)).status_code == 413
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(
            pool.map(lambda s: client.put(url, **args, content=s.encode()).status_code, [XML, TIMEWISE])
        )
    assert sorted(results) == [200, 409]
    with client.app.state.database.session_factory() as db:
        row = db.get_one(Score, score)
        row.content_type = "application/vnd.recordare.musicxml+xml"
        db.commit()
    assert client.put(url, **args, content=XML.encode()).status_code == 422


def test_recognition_finishing_after_a_file_share_preserves_both_sources(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    entered, finish = Event(), Event()

    class SlowRecognition:
        def process(self, source: Path, output_dir: Path) -> OmrDraftResult:
            entered.set()
            assert finish.wait(10)
            return OmrDraftResult(regions=[], warnings=[], music_xml=TIMEWISE.encode())

    client.app.state.omr_drafts.processor = SlowRecognition()
    leader = auth(ensemble["leader"]["accessToken"])
    member = auth(ensemble["member"]["accessToken"])
    score = _uploaded_score(client, ensemble)["id"]
    path = f"/api/scores/{score}/accompaniment"
    job = client.post(
        f"/api/scores/{score}/omr-drafts", headers=leader, json={"expectedMeasureMapRevision": 0}
    ).json()["id"]
    try:
        assert entered.wait(3)
        share = client.put(
            path + "/file",
            headers={**leader, "Content-Type": MIME},
            params={"filename": "판본.musicxml"},
            content=XML.encode(),
        )
        assert share.status_code == 200, share.text
        file_id = share.json()["approvedJobId"]
    finally:
        finish.set()
    assert _wait_for_job(client, job, ensemble["leader"]["accessToken"])["status"] == "succeeded"
    assert client.get(path + "/status", headers=leader).json() == {
        "draftJobId": job,
        "approvedJobId": file_id,
    }
    assert client.get(path + "/status", headers=member).json()["draftJobId"] is None
    assert client.get(path, headers=leader, params={"draftJobId": job}).json()["musicXml"] == TIMEWISE
    assert client.get(path, headers=member).json()["fileName"] == "판본.musicxml"
    assert (
        client.put(
            path, headers=leader, json={"draftJobId": job, "expectedApprovedJobId": file_id}
        ).status_code
        == 204
    )
    assert client.get(path, headers=member).json() == {"jobId": job, "musicXml": TIMEWISE}
    replacement = client.put(
        path + "/file",
        headers={**leader, "Content-Type": MIME},
        params={"filename": "재검토.xml", "expectedApprovedJobId": job},
        content=XML.encode(),
    )
    assert replacement.status_code == 200 and replacement.json()["draftJobId"] == job


def test_leader_demoted_during_file_validation_cannot_publish(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    score = _uploaded_score(client, ensemble)["id"]
    path = f"/api/scores/{score}/accompaniment"
    entered, finish = Event(), Event()

    def delayed_validation(content: bytearray, name: str, source_id: str) -> bytes:
        entered.set()
        assert finish.wait(10)
        return pack_companion_file(content, name, source_id)

    monkeypatch.setattr("app.routers.scores.pack_companion_file", delayed_validation)
    with ThreadPoolExecutor(max_workers=1) as pool:
        upload = pool.submit(
            client.put,
            path + "/file",
            params={"filename": "changed.xml"},
            content=XML.encode(),
            headers={**auth(ensemble["leader"]["accessToken"]), "Content-Type": MIME},
        )
        try:
            assert entered.wait(5)
            removed = client.patch(
                f"/api/groups/{ensemble['group']['id']}/members/{ensemble['leader']['user']['id']}",
                headers=auth(ensemble["owner"]["accessToken"]),
                json={"role": "member"},
            )
            assert removed.status_code == 200
        finally:
            finish.set()
        assert upload.result(timeout=10).status_code == 403
    assert client.get(path, headers=auth(ensemble["member"]["accessToken"])).json() is None


def test_pitch_copy_rechecks_omr_candidate_after_upload_validation(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    client.app.state.omr_drafts.processor = FakeOmrProcessor()
    token = ensemble["leader"]["accessToken"]
    leader, member = auth(token), auth(ensemble["member"]["accessToken"])
    score = _uploaded_score(client, ensemble)["id"]
    path = f"/api/scores/{score}/accompaniment"

    def recognize() -> str:
        started = client.post(
            f"/api/scores/{score}/omr-drafts", headers=leader, json={"expectedMeasureMapRevision": 0}
        )
        assert started.status_code == 202, started.text
        job: str = started.json()["id"]
        assert _wait_for_job(client, job, token)["status"] == "succeeded"
        return job

    def upload(headers: dict[str, str], **query: str):
        return client.put(
            path + "/file",
            params={"filename": "review.musicxml", **query},
            headers={**headers, "Content-Type": MIME},
            content=XML.encode(),
        )

    assert upload(leader, expectedDraftJobId="missing").status_code == 409
    first = recognize()
    assert upload(member, expectedDraftJobId=first).status_code == 403
    existing = upload(leader, expectedDraftJobId=first)
    assert existing.status_code == 200, existing.text
    approved = existing.json()["approvedJobId"]
    entered, finish = Event(), Event()

    def wait_before_mutation(content: bytearray, name: str, source_id: str) -> bytes:
        packed = pack_companion_file(content, name, source_id)
        entered.set()
        assert finish.wait(10)
        return packed

    monkeypatch.setattr("app.routers.scores.pack_companion_file", wait_before_mutation)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(upload, leader, expectedApprovedJobId=approved, expectedDraftJobId=first)
        try:
            assert entered.wait(5)
            second = recognize()
            assert first != second
        finally:
            finish.set()
        assert pending.result(timeout=10).status_code == 409
    assert client.get(path + "/status", headers=leader).json() == {
        "draftJobId": second,
        "approvedJobId": approved,
    }
    assert client.get(path, headers=member).json()["jobId"] == approved
    assert upload(leader, expectedApprovedJobId="other", expectedDraftJobId=second).status_code == 409
    retry = upload(leader, expectedApprovedJobId=approved, expectedDraftJobId=second)
    assert retry.status_code == 200, retry.text
    assert retry.json()["draftJobId"] == second
    assert retry.json()["approvedJobId"] != approved
