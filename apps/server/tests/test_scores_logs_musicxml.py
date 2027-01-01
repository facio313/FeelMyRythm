from __future__ import annotations

import io
import zipfile
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import MeasureMap, Score, StorageDeletionJob, utcnow
from app.storage import ObjectStoragePromotionError

from .conftest import auth


def _text_annotation(text: str, measure_number: int = 1) -> dict[str, Any]:
    return {
        "kind": "text",
        "page": 1,
        "measureNumber": measure_number,
        "payload": {"x": 0.5, "y": 0.5, "text": text, "anchorType": "measure"},
    }


def _pen_annotation() -> dict[str, Any]:
    return {
        "kind": "pen",
        "page": 1,
        "measureNumber": 1,
        "payload": {"points": [{"x": 0.1, "y": 0.2}, {"x": 0.2, "y": 0.3}]},
    }


def _uploaded_score(
    client: TestClient,
    ensemble: dict[str, Any],
    filename: str = "part.pdf",
    *,
    payload: bytes = b"%PDF-1.7\nscore-data",
    content_type: str = "application/pdf",
) -> dict[str, Any]:
    repertoire_id = ensemble["repertoire"]["id"]
    leader_headers = auth(ensemble["leader"]["accessToken"])
    presign = client.post(
        f"/api/repertoire/{repertoire_id}/scores/presign",
        headers=leader_headers,
        json={
            "filename": filename,
            "contentType": content_type,
            "sizeBytes": len(payload),
            "kind": "part",
            "instrument": "violin",
        },
    )
    assert presign.status_code == 201, presign.text
    target = presign.json()
    assert target["storageKey"].startswith("staging/scores/")
    with client.app.state.database.session_factory() as db:
        pending = db.get(Score, target["scoreId"])
        assert pending is not None
        assert pending.upload_status == "pending"
        assert pending.staging_key == target["storageKey"]
        assert pending.storage_key.startswith(f"scores/{repertoire_id}/")
        assert pending.storage_key != pending.staging_key
        assert pending.upload_expires_at is not None
    upload = client.put(target["uploadUrl"], content=payload, headers=target["headers"])
    assert upload.status_code == 204, upload.text
    completed = client.post(
        f"/api/scores/{target['scoreId']}/complete",
        headers=leader_headers,
        json={"sizeBytes": len(payload)},
    )
    assert completed.status_code == 200, completed.text
    with client.app.state.database.session_factory() as db:
        promoted = db.get(Score, target["scoreId"])
        assert promoted is not None
        assert client.app.state.storage.exists(promoted.storage_key, len(payload))
        staging_job = db.scalar(
            select(StorageDeletionJob).where(StorageDeletionJob.storage_key == target["storageKey"])
        )
        assert staging_job is not None
        assert staging_job.guard_until is None  # Local publishers recheck pending state under lock.
    return completed.json()


def test_cancel_pending_upload_never_deletes_a_completed_score(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    headers = auth(ensemble["leader"]["accessToken"])
    score = _uploaded_score(client, ensemble)
    path = f"/api/scores/{score['id']}"
    assert client.delete(f"{path}?pendingOnly=true", headers=headers).status_code == 409
    assert client.get(path, headers=headers).json()["uploadStatus"] == "ready"
    assert client.get(f"{path}/download", headers=headers).status_code == 200

    target = client.post(
        f"/api/repertoire/{ensemble['repertoire']['id']}/scores/presign",
        headers=headers,
        json={"filename": "temp.pdf", "kind": "full", "sizeBytes": 5, "contentType": "application/pdf"},
    )
    assert target.status_code == 201
    path = f"/api/scores/{target.json()['scoreId']}"
    assert client.delete(f"{path}?pendingOnly=true", headers=headers).status_code == 204
    with client.app.state.database.session_factory() as db:
        assert db.get(Score, target.json()["scoreId"]) is None


def test_local_presigned_upload_download_and_score_permissions(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    denied = client.post(
        f"/api/repertoire/{repertoire_id}/scores/presign",
        headers=auth(ensemble["member"]["accessToken"]),
        json={
            "filename": "part.pdf",
            "contentType": "application/pdf",
            "sizeBytes": 5,
            "kind": "part",
            "instrument": "cello",
        },
    )
    assert denied.status_code == 403
    score = _uploaded_score(client, ensemble, "실내악 파트보.pdf")
    assert score["uploadStatus"] == "ready"
    download = client.get(
        f"/api/scores/{score['id']}/download",
        headers=auth(ensemble["member"]["accessToken"]),
    )
    assert download.status_code == 200
    content = client.get(download.json()["url"])
    assert content.content.startswith(b"%PDF-1.7")


@pytest.mark.parametrize("limit", [None, 1024, 2_500_000])
def test_presign_reports_the_configured_size_limit(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch, limit: int | None
) -> None:
    if limit is None:
        limit = int(client.app.state.settings.max_upload_bytes)
    else:
        monkeypatch.setattr(client.app.state.settings, "max_upload_bytes", limit)
    for size in (limit - 1, limit, limit + 1):
        response = client.post(
            f"/api/repertoire/{ensemble['repertoire']['id']}/scores/presign",
            headers=auth(ensemble["leader"]["accessToken"]),
            json={
                "filename": "score.pdf",
                "kind": "full",
                "sizeBytes": size,
                "contentType": "application/pdf",
            },
        )
        if size <= limit:
            assert response.status_code == 201
        else:
            assert response.status_code == 413
            assert response.json()["detail"]["maxUploadBytes"] == limit


def test_presign_failure_does_not_leave_a_pending_score(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    repertoire_id = ensemble["repertoire"]["id"]

    def fail_target(*_: object, **__: object) -> None:
        raise RuntimeError("presign unavailable")

    monkeypatch.setattr(client.app.state.storage, "create_upload_target", fail_target)
    with pytest.raises(RuntimeError, match="presign unavailable"):
        client.post(
            f"/api/repertoire/{repertoire_id}/scores/presign",
            headers=auth(ensemble["leader"]["accessToken"]),
            json={
                "filename": "part.pdf",
                "contentType": "application/pdf",
                "sizeBytes": 5,
                "kind": "part",
                "instrument": "violin",
            },
        )

    with client.app.state.database.session_factory() as db:
        pending = db.scalar(
            select(func.count()).select_from(Score).where(Score.repertoire_id == repertoire_id)
        )
    assert pending == 0


def test_local_upload_requires_live_pending_row_and_exact_declared_size(
    client: TestClient,
    ensemble: dict[str, Any],
) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    headers = auth(ensemble["leader"]["accessToken"])

    def presign(filename: str, size: int) -> dict[str, Any]:
        response = client.post(
            f"/api/repertoire/{repertoire_id}/scores/presign",
            headers=headers,
            json={
                "filename": filename,
                "contentType": "application/pdf",
                "sizeBytes": size,
                "kind": "part",
                "instrument": "violin",
            },
        )
        assert response.status_code == 201, response.text
        return response.json()

    short = presign("short.pdf", 5)
    short_response = client.put(short["uploadUrl"], content=b"1234", headers=short["headers"])
    assert short_response.status_code == 409
    assert not client.app.state.storage.resolve_key(short["storageKey"]).exists()

    oversized = presign("oversized.pdf", 4)
    oversized_response = client.put(
        oversized["uploadUrl"],
        content=b"12345",
        headers=oversized["headers"],
    )
    assert oversized_response.status_code == 409
    assert not client.app.state.storage.resolve_key(oversized["storageKey"]).exists()

    deleted = presign("deleted.pdf", 4)
    assert client.delete(f"/api/scores/{deleted['scoreId']}", headers=headers).status_code == 204
    deleted_response = client.put(
        deleted["uploadUrl"],
        content=b"1234",
        headers=deleted["headers"],
    )
    assert deleted_response.status_code == 410
    assert not client.app.state.storage.resolve_key(deleted["storageKey"]).exists()

    expired = presign("expired.pdf", 4)
    with client.app.state.database.session_factory() as db:
        score = db.get(Score, expired["scoreId"])
        assert score is not None
        score.upload_expires_at = utcnow() - timedelta(seconds=1)
        db.commit()
    expired_response = client.put(
        expired["uploadUrl"],
        content=b"1234",
        headers=expired["headers"],
    )
    assert expired_response.status_code == 410
    assert not client.app.state.storage.resolve_key(expired["storageKey"]).exists()


def test_local_upload_rechecks_pending_row_after_stream_before_publish(
    client: TestClient,
    ensemble: dict[str, Any],
) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    headers = auth(ensemble["leader"]["accessToken"])
    response = client.post(
        f"/api/repertoire/{repertoire_id}/scores/presign",
        headers=headers,
        json={
            "filename": "raced.pdf",
            "contentType": "application/pdf",
            "sizeBytes": 4,
            "kind": "part",
            "instrument": "violin",
        },
    )
    target = response.json()

    def raced_body() -> Any:
        yield b"12"
        with client.app.state.database.session_factory() as db:
            score = db.get(Score, target["scoreId"])
            assert score is not None
            db.delete(score)
            db.commit()
        yield b"34"

    upload = client.put(target["uploadUrl"], content=raced_body(), headers=target["headers"])
    assert upload.status_code == 410
    assert not client.app.state.storage.resolve_key(target["storageKey"]).exists()


def test_complete_recovers_when_promote_succeeds_before_database_commit_failure(
    client: TestClient,
    ensemble: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    headers = auth(ensemble["leader"]["accessToken"])
    payload = b"complete-retry"
    presign = client.post(
        f"/api/repertoire/{repertoire_id}/scores/presign",
        headers=headers,
        json={
            "filename": "retry.pdf",
            "contentType": "application/pdf",
            "sizeBytes": len(payload),
            "kind": "part",
            "instrument": "violin",
        },
    ).json()
    assert client.put(presign["uploadUrl"], content=payload, headers=presign["headers"]).status_code == 204

    original_commit = Session.commit
    failed = False

    def fail_ready_commit(session: Session) -> None:
        nonlocal failed
        if not failed and any(isinstance(row, StorageDeletionJob) for row in session.new):
            failed = True
            raise RuntimeError("commit failed after promote")
        original_commit(session)

    monkeypatch.setattr(Session, "commit", fail_ready_commit)
    with pytest.raises(RuntimeError, match="commit failed after promote"):
        client.post(
            f"/api/scores/{presign['scoreId']}/complete",
            headers=headers,
            json={"sizeBytes": len(payload)},
        )

    with client.app.state.database.session_factory() as db:
        pending = db.get(Score, presign["scoreId"])
        assert pending is not None
        assert pending.upload_status == "pending"
        assert client.app.state.storage.exists(pending.storage_key, len(payload))
        assert db.scalar(select(func.count()).select_from(StorageDeletionJob)) == 0

    monkeypatch.setattr(Session, "commit", original_commit)
    retried = client.post(
        f"/api/scores/{presign['scoreId']}/complete",
        headers=headers,
        json={"sizeBytes": len(payload)},
    )
    assert retried.status_code == 200, retried.text
    assert retried.json()["uploadStatus"] == "ready"


def test_promote_failure_keeps_score_pending(
    client: TestClient,
    ensemble: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    score = _uploaded_score(client, ensemble)
    with client.app.state.database.session_factory() as db:
        row = db.get(Score, score["id"])
        assert row is not None
        row.upload_status = "pending"
        db.commit()

    def fail_promote(*_: object) -> None:
        raise ObjectStoragePromotionError("provider unavailable")

    monkeypatch.setattr(client.app.state.storage, "promote", fail_promote)
    response = client.post(
        f"/api/scores/{score['id']}/complete",
        headers=auth(ensemble["leader"]["accessToken"]),
        json={"sizeBytes": score["sizeBytes"]},
    )
    assert response.status_code == 409
    with client.app.state.database.session_factory() as db:
        pending = db.get(Score, score["id"])
        assert pending is not None
        assert pending.upload_status == "pending"


def test_musicxml_layout_coordinates_and_annotation_authors_are_preserved(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    score = _uploaded_score(
        client,
        ensemble,
        "etude.musicxml",
        payload=b"<score-partwise></score-partwise>",
        content_type="application/vnd.recordare.musicxml+xml",
    )
    leader = auth(ensemble["leader"]["accessToken"])
    member = auth(ensemble["member"]["accessToken"])
    path = f"/api/scores/{score['id']}"
    region = {"page": 1, "measureNumber": 1, "rect": {"x": 0.1, "y": 0.2, "w": 0.3, "h": 0.1}}
    regions = [region, {**region, "measureNumber": 2, "layout": "fixed-960"}]
    saved = client.put(
        f"{path}/measure-map",
        headers=leader,
        json={"expectedRevision": 0, "measureNumberOffset": 0, "regions": regions},
    )
    assert saved.status_code == 200, saved.text
    settings = client.get(f"{path}/settings", headers=member).json()
    assert settings["measureMap"]["regions"] == regions
    stroke = _pen_annotation()
    mark = _text_annotation("mf")
    mark["payload"]["anchorType"] = "page"
    for annotation in (stroke, mark):
        annotation["payload"]["layout"] = "fixed-960"
        response = client.post(
            f"{path}/annotations", headers=member, json={"scope": "project", "data": annotation}
        )
        assert response.status_code == 201, response.text
        assert response.json()["authorName"] == "Member"
    notes = client.get(f"{path}/annotations", headers=leader).json()
    assert len(notes) == 2
    assert all(item["authorName"] == "Member" for item in notes)
    assert all(item["data"]["payload"]["layout"] == "fixed-960" for item in notes)


def test_measure_map_and_annotation_revision_visibility(client: TestClient, ensemble: dict[str, Any]) -> None:
    score = _uploaded_score(client, ensemble)
    leader_headers = auth(ensemble["leader"]["accessToken"])
    member_headers = auth(ensemble["member"]["accessToken"])
    first_map = client.put(
        f"/api/scores/{score['id']}/measure-map",
        headers=leader_headers,
        json={
            "expectedRevision": 0,
            "measureNumberOffset": 0,
            "regions": [
                {
                    "page": 1,
                    "measureNumber": 1,
                    "rect": {"x": 0.1, "y": 0.2, "w": 0.3, "h": 0.1},
                }
            ],
        },
    )
    assert first_map.status_code == 200
    assert first_map.json()["revision"] == 1
    stale = client.put(
        f"/api/scores/{score['id']}/measure-map",
        headers=leader_headers,
        json={"expectedRevision": 0, "measureNumberOffset": 0, "regions": []},
    )
    assert stale.status_code == 409

    invalid_annotation = client.post(
        f"/api/scores/{score['id']}/annotations",
        headers=member_headers,
        json={"scope": "private", "data": {"text": "not renderable"}},
    )
    assert invalid_annotation.status_code == 422

    private = client.post(
        f"/api/scores/{score['id']}/annotations",
        headers=member_headers,
        json={"scope": "private", "data": _pen_annotation()},
    ).json()
    project = client.post(
        f"/api/scores/{score['id']}/annotations",
        headers=member_headers,
        json={"scope": "project", "data": _text_annotation("crescendo")},
    ).json()
    member_rows = client.get(f"/api/scores/{score['id']}/annotations", headers=member_headers).json()
    assert {item["id"] for item in member_rows} == {private["id"], project["id"]}
    leader_rows = client.get(f"/api/scores/{score['id']}/annotations", headers=leader_headers).json()
    assert [item["id"] for item in leader_rows] == [project["id"]]
    assert (
        client.put(
            f"/api/annotations/{project['id']}",
            headers=member_headers,
            json={"expectedRevision": 0, "data": _text_annotation("stale")},
        ).status_code
        == 409
    )
    updated = client.put(
        f"/api/annotations/{project['id']}",
        headers=member_headers,
        json={"expectedRevision": 1, "data": _text_annotation("forte")},
    )
    assert updated.json()["revision"] == 2


def test_repertoire_access_reports_membership_role_and_denies_outsiders(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    for identity, expected_role in (
        (ensemble["owner"], "owner"),
        (ensemble["leader"], "leader"),
        (ensemble["member"], "member"),
    ):
        response = client.get(
            f"/api/repertoire/{repertoire_id}/access",
            headers=auth(identity["accessToken"]),
        )
        assert response.status_code == 200, response.text
        assert response.json() == {"role": expected_role, "groupId": ensemble["group"]["id"]}

    denied = client.get(
        f"/api/repertoire/{repertoire_id}/access",
        headers=auth(ensemble["outsider"]["accessToken"]),
    )
    assert denied.status_code == 403


def test_repertoire_annotations_span_scores_and_preserve_private_visibility(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    member_headers = auth(ensemble["member"]["accessToken"])
    leader_headers = auth(ensemble["leader"]["accessToken"])
    first_score = _uploaded_score(client, ensemble)
    second_score = _uploaded_score(client, ensemble)

    member_private = client.post(
        f"/api/scores/{first_score['id']}/annotations",
        headers=member_headers,
        json={"scope": "private", "data": _text_annotation("member", 12)},
    ).json()
    member_project = client.post(
        f"/api/scores/{first_score['id']}/annotations",
        headers=member_headers,
        json={"scope": "project", "data": _text_annotation("shared one", 13)},
    ).json()
    leader_private = client.post(
        f"/api/scores/{second_score['id']}/annotations",
        headers=leader_headers,
        json={"scope": "private", "data": _text_annotation("leader", 12)},
    ).json()
    leader_project = client.post(
        f"/api/scores/{second_score['id']}/annotations",
        headers=leader_headers,
        json={"scope": "project", "data": _text_annotation("shared two", 14)},
    ).json()

    member_response = client.get(f"/api/repertoire/{repertoire_id}/annotations", headers=member_headers)
    assert member_response.status_code == 200, member_response.text
    assert {row["id"] for row in member_response.json()} == {
        member_private["id"],
        member_project["id"],
        leader_project["id"],
    }
    assert {row["scoreId"] for row in member_response.json()} == {
        first_score["id"],
        second_score["id"],
    }

    leader_response = client.get(f"/api/repertoire/{repertoire_id}/annotations", headers=leader_headers)
    assert leader_response.status_code == 200, leader_response.text
    assert {row["id"] for row in leader_response.json()} == {
        member_project["id"],
        leader_private["id"],
        leader_project["id"],
    }
    denied = client.get(
        f"/api/repertoire/{repertoire_id}/annotations",
        headers=auth(ensemble["outsider"]["accessToken"]),
    )
    assert denied.status_code == 403


def test_repertoire_score_count_only_includes_ready_uploads(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    leader_headers = auth(ensemble["leader"]["accessToken"])
    payload = b"%PDF-1.7\npending-score"
    presign = client.post(
        f"/api/repertoire/{repertoire_id}/scores/presign",
        headers=leader_headers,
        json={
            "filename": "pending.pdf",
            "contentType": "application/pdf",
            "sizeBytes": len(payload),
            "kind": "full",
            "instrument": "",
        },
    )
    assert presign.status_code == 201, presign.text
    target = presign.json()
    pending_repertoire = client.get(f"/api/repertoire/{repertoire_id}", headers=leader_headers)
    assert pending_repertoire.json()["scoreCount"] == 0
    pending_list = client.get(f"/api/repertoire/{repertoire_id}/scores", headers=leader_headers)
    assert pending_list.status_code == 200
    assert pending_list.json() == []
    assert client.get(f"/api/scores/{target['scoreId']}", headers=leader_headers).status_code == 404

    assert client.put(target["uploadUrl"], content=payload, headers=target["headers"]).status_code == 204
    completed = client.post(
        f"/api/scores/{target['scoreId']}/complete",
        headers=leader_headers,
        json={"sizeBytes": len(payload)},
    )
    assert completed.status_code == 200, completed.text
    repeated = client.post(
        f"/api/scores/{target['scoreId']}/complete",
        headers=leader_headers,
        json={"sizeBytes": len(payload)},
    )
    assert repeated.status_code == 200
    assert repeated.json()["id"] == target["scoreId"]
    ready_repertoire = client.get(f"/api/repertoire/{repertoire_id}", headers=leader_headers)
    assert ready_repertoire.json()["scoreCount"] == 1


@pytest.mark.parametrize("endpoint", ["measure-map", "settings"])
def test_first_measure_map_insert_integrity_error_rolls_back_as_conflict(
    client: TestClient,
    ensemble: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    endpoint: str,
) -> None:
    score = _uploaded_score(client, ensemble)
    leader_headers = auth(ensemble["leader"]["accessToken"])
    original_commit = Session.commit
    original_rollback = Session.rollback
    rollback_calls: list[Session] = []

    def fail_measure_map_insert(session: Session) -> None:
        if any(isinstance(row, MeasureMap) for row in session.new):
            raise IntegrityError("INSERT INTO measure_maps", {}, RuntimeError("concurrent insert"))
        original_commit(session)

    def track_rollback(session: Session) -> None:
        rollback_calls.append(session)
        original_rollback(session)

    monkeypatch.setattr(Session, "commit", fail_measure_map_insert)
    monkeypatch.setattr(Session, "rollback", track_rollback)
    payload: dict[str, Any] = {
        "expectedRevision": 0,
        "measureNumberOffset": 0,
        "regions": [],
    }
    if endpoint == "settings":
        payload = {
            "kind": "full",
            "instrument": "Changed",
            "expectedMeasureMapRevision": 0,
            "measureNumberOffset": 0,
            "regions": [],
        }

    response = client.put(f"/api/scores/{score['id']}/{endpoint}", headers=leader_headers, json=payload)
    assert response.status_code == 409, response.text
    assert response.json()["detail"]["message"] == "measure map was concurrently updated"
    assert len(rollback_calls) == 1
    assert client.get(f"/api/scores/{score['id']}/measure-map", headers=leader_headers).status_code == 404
    persisted_score = client.get(f"/api/scores/{score['id']}", headers=leader_headers).json()
    assert persisted_score["kind"] == "part"
    assert persisted_score["instrument"] == "violin"


def test_legacy_number_only_measure_regions_need_explicit_remapping(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    score = _uploaded_score(client, ensemble)
    headers = auth(ensemble["leader"]["accessToken"])
    path = f"/api/scores/{score['id']}"
    with client.app.state.database.session_factory() as db:
        db.add(
            MeasureMap(
                score_id=score["id"],
                revision=3,
                regions=[{"measure": 1}],
                measure_number_offset=2,
                updated_by_id=ensemble["leader"]["user"]["id"],
            )
        )
        db.commit()
    original = client.get(f"{path}/measure-map", headers=headers).json()
    assert original["regions"] == []
    assert original["unmappedNumbers"] == [1]
    assert client.get(f"{path}/settings", headers=headers).json()["measureMap"] == original
    stale = {"kind": "part", "expectedMeasureMapRevision": 3, "regions": []}
    assert client.put(f"{path}/settings", headers=headers, json=stale).status_code == 409
    region = {"page": 1, "measureNumber": 1, "rect": {"x": 0, "y": 0, "w": 0.5, "h": 0.2}}
    body = {"regions": [region], "expectedRevision": 3, "measureNumberOffset": 2}
    assert client.put(f"{path}/measure-map", headers=headers, json=body).status_code == 409
    assert client.get(f"{path}/measure-map", headers=headers).json() == original
    saved = client.put(f"{path}/measure-map", headers=headers, json={**body, "replaceUnmapped": True}).json()
    assert saved["revision"] == 4
    assert saved["regions"] == [region] and saved["measureNumberOffset"] == 2
    assert "unmappedNumbers" not in saved


def test_score_settings_read_and_legacy_patch_share_one_revision(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    score = _uploaded_score(client, ensemble)
    headers = auth(ensemble["leader"]["accessToken"])
    path = f"/api/scores/{score['id']}"
    initial = client.get(f"{path}/settings", headers=headers).json()
    assert initial == {"score": score, "measureMap": None, "omrEnabled": True}
    assert client.patch(path, headers=headers, json={"instrument": "Flute"}).status_code == 200
    stale = client.put(
        f"{path}/settings",
        headers=headers,
        json={
            "kind": "part",
            "instrument": "violin",
            "expectedMeasureMapRevision": 0,
            "measureNumberOffset": 2,
            "regions": [],
        },
    )
    assert stale.status_code == 409
    current = client.get(f"{path}/settings", headers=auth(ensemble["member"]["accessToken"])).json()
    assert current["score"]["instrument"] == "Flute"
    assert current["measureMap"]["revision"] == 1
    assert current["measureMap"]["measureNumberOffset"] == 0
    assert (
        client.get(f"{path}/settings", headers=auth(ensemble["outsider"]["accessToken"])).status_code == 403
    )
    assert client.delete(path, headers=headers).status_code == 204
    assert client.get(f"{path}/settings", headers=headers).status_code == 404


def test_score_settings_update_is_atomic_on_measure_map_conflict(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    score = _uploaded_score(client, ensemble)
    leader_headers = auth(ensemble["leader"]["accessToken"])
    settings = client.put(
        f"/api/scores/{score['id']}/settings",
        headers=leader_headers,
        json={
            "kind": "full",
            "instrument": "Cello",
            "expectedMeasureMapRevision": 0,
            "measureNumberOffset": 10,
            "regions": [
                {
                    "page": 1,
                    "measureNumber": 1,
                    "rect": {"x": 0.1, "y": 0.2, "w": 0.3, "h": 0.1},
                }
            ],
        },
    )
    assert settings.status_code == 200, settings.text
    assert settings.json()["score"]["instrument"] == "Cello"
    assert settings.json()["measureMap"]["revision"] == 1
    assert settings.json()["measureMap"]["measureNumberOffset"] == 10

    stale = client.put(
        f"/api/scores/{score['id']}/settings",
        headers=leader_headers,
        json={
            "kind": "part",
            "instrument": "Bass",
            "expectedMeasureMapRevision": 0,
            "measureNumberOffset": 20,
            "regions": [],
        },
    )
    assert stale.status_code == 409
    persisted_score = client.get(f"/api/scores/{score['id']}", headers=leader_headers).json()
    persisted_map = client.get(f"/api/scores/{score['id']}/measure-map", headers=leader_headers).json()
    assert persisted_score["kind"] == "full"
    assert persisted_score["instrument"] == "Cello"
    assert persisted_map["measureNumberOffset"] == 10


def test_logs_todos_and_calibrations(client: TestClient, ensemble: dict[str, Any]) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    member = ensemble["member"]
    member_headers = auth(member["accessToken"])
    log = client.post(
        f"/api/repertoire/{repertoire_id}/logs",
        headers=member_headers,
        json={"content": "Measure 26 crescendo", "anchors": [{"measureNumber": 26}]},
    )
    assert log.status_code == 201
    todo = client.post(
        f"/api/repertoire/{repertoire_id}/todos",
        headers=member_headers,
        json={
            "content": "Practice bowing",
            "practiceLogId": log.json()["id"],
            "assigneeId": member["user"]["id"],
            "dueDate": "2026-09-01",
        },
    )
    assert todo.status_code == 201, todo.text
    toggled = client.patch(f"/api/todos/{todo.json()['id']}", headers=member_headers, json={"done": True})
    assert toggled.json()["done"] is True
    assert (
        client.get(
            f"/api/repertoire/{repertoire_id}/logs",
            headers=auth(ensemble["outsider"]["accessToken"]),
        ).status_code
        == 403
    )

    calibration = client.put(
        "/api/calibrations",
        headers=member_headers,
        json={"deviceFingerprint": "iphone-1", "outputLabel": "speaker", "offsetMs": 12.5},
    )
    assert calibration.status_code == 200
    replaced = client.put(
        "/api/calibrations",
        headers=member_headers,
        json={"deviceFingerprint": "iphone-1", "outputLabel": "speaker", "offsetMs": 8.5},
    )
    assert replaced.json()["id"] == calibration.json()["id"]
    assert replaced.json()["offsetMs"] == 8.5


def test_log_anchors_require_a_renderable_shape_and_matching_repertoire(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    leader_headers = auth(ensemble["leader"]["accessToken"])
    for anchors in ([{}], [{"scoreId": "partial", "page": 1, "x": 0.2}]):
        response = client.post(
            f"/api/repertoire/{repertoire_id}/logs",
            headers=leader_headers,
            json={"content": "Invalid anchor", "anchors": anchors},
        )
        assert response.status_code == 422

    matching_score = _uploaded_score(client, ensemble)
    score_measure_anchor = client.post(
        f"/api/repertoire/{repertoire_id}/logs",
        headers=leader_headers,
        json={
            "content": "Part-specific measure",
            "anchors": [{"measureNumber": 8, "scoreId": matching_score["id"]}],
        },
    )
    assert score_measure_anchor.status_code == 201, score_measure_anchor.text

    other_repertoire = client.post(
        f"/api/projects/{ensemble['project']['id']}/repertoire",
        headers=leader_headers,
        json={"title": "Other piece", "composer": "", "notes": ""},
    ).json()
    other_score = _uploaded_score(client, {**ensemble, "repertoire": other_repertoire})
    cross_repertoire = client.post(
        f"/api/repertoire/{repertoire_id}/logs",
        headers=leader_headers,
        json={
            "content": "Wrong score",
            "anchors": [{"scoreId": other_score["id"], "page": 1, "x": 0.2, "y": 0.3}],
        },
    )
    assert cross_repertoire.status_code == 422


@pytest.mark.parametrize(
    ("filename", "compressed"),
    [("etude.musicxml", False), ("etude.mxl", True), ("etude.MUSICMXL", False), ("etude.musicmxl", True)],
)
def test_musicxml_parser_builds_tempo_and_repeat_draft(
    client: TestClient, ensemble: dict[str, Any], filename: str, compressed: bool
) -> None:
    xml = b"""<?xml version="1.0"?>
    <score-partwise version="4.0">
      <work><work-title>Etude</work-title></work>
      <part-list><score-part id="P1"><part-name>Violin</part-name></score-part></part-list>
      <part id="P1">
        <measure number="1"><attributes><time><beats>6</beats><beat-type>8</beat-type></time></attributes>
          <direction><direction-type><metronome><beat-unit>quarter</beat-unit><beat-unit-dot/>
            <per-minute>72</per-minute></metronome></direction-type><sound tempo="108"/></direction>
          <barline><repeat direction="forward"/></barline></measure>
        <measure number="2"><barline><repeat direction="backward" times="2"/></barline></measure>
      </part>
    </score-partwise>"""
    if compressed:
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("metadata.xml", "<metadata/>")
            archive.writestr(
                "META-INF/container.xml",
                '<container><rootfiles><rootfile full-path="parts/first.xml"/></rootfiles></container>',
            )
            archive.writestr("parts/first.xml", xml)
        xml = data.getvalue()
    response = client.post(
        f"/api/repertoire/{ensemble['repertoire']['id']}/musicxml/draft",
        headers=auth(ensemble["leader"]["accessToken"]),
        files={"file": (filename, xml, "application/octet-stream")},
    )
    assert response.status_code == 200, response.text
    draft = response.json()
    assert draft["title"] == "Etude"
    assert draft["totalMeasures"] == 2
    assert draft["sections"][0]["beatUnit"] == "dottedQuarter"
    assert draft["sections"][0]["bpm"] == 72
    assert "anacrusis" not in draft
    assert draft["jumps"] == [{"type": "repeat", "startMeasure": 1, "endMeasure": 2, "times": 2}]


def test_edit_practice_items_without_replacing_other_work(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    base = f"/api/repertoire/{ensemble['repertoire']['id']}"
    member = auth(ensemble["member"]["accessToken"])
    leader = auth(ensemble["leader"]["accessToken"])
    owner = auth(ensemble["owner"]["accessToken"])
    log = client.post(
        f"{base}/logs",
        headers=owner,
        json={"content": "Original", "anchors": [{"measureNumber": 1}, {"measureNumber": 2, "note": "Keep"}]},
    ).json()
    log_path = f"/api/logs/{log['id']}"
    assert client.patch(log_path, headers=member, json={"content": "Unrelated"}).status_code == 403
    edited = client.patch(
        log_path, headers=leader, json={"content": "Corrected", "expectedUpdatedAt": log["updatedAt"]}
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["anchors"] == log["anchors"]
    assert edited.json()["createdAt"] == log["createdAt"]
    assert (
        client.patch(
            log_path, headers=owner, json={"anchors": [], "expectedUpdatedAt": log["updatedAt"]}
        ).status_code
        == 409
    )
    todo = client.post(
        f"{base}/todos",
        headers=owner,
        json={
            "practiceLogId": log["id"],
            "content": "First",
            "assigneeId": ensemble["member"]["user"]["id"],
            "dueDate": "2026-01-31",
        },
    ).json()
    todo_path = f"/api/todos/{todo['id']}"
    sibling = client.post(
        f"{base}/todos", headers=leader, json={"content": "Other", "practiceLogId": log["id"]}
    ).json()
    assert (
        client.patch(f"/api/todos/{sibling['id']}", headers=member, json={"content": "Unrelated"}).status_code
        == 403
    )
    changed = client.patch(
        todo_path,
        headers=member,
        json={"content": "Revised", "dueDate": None, "expectedUpdatedAt": todo["updatedAt"]},
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["dueDate"] is None and changed.json()["createdAt"] == todo["createdAt"]
    assert client.delete(todo_path, headers=member).status_code == 403
    assert (
        client.patch(
            todo_path, headers=leader, json={"done": True, "expectedUpdatedAt": todo["updatedAt"]}
        ).status_code
        == 409
    )
    changed = client.patch(
        todo_path, headers=owner, json={"assigneeId": None, "expectedUpdatedAt": changed.json()["updatedAt"]}
    )
    assert changed.status_code == 200 and changed.json()["assigneeId"] is None
    assert client.patch(todo_path, headers=member, json={"done": True}).status_code == 403
    assert client.delete(todo_path, headers=leader).status_code == 204
    assert client.get(f"{base}/todos", headers=owner).json() == [sibling]
    assert client.get(log_path, headers=owner).json() == edited.json()


@pytest.mark.parametrize("failure", ["bytes", "files", "copy"])
def test_local_capacity_failure_before_transfer_and_promotion(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch, failure: str
) -> None:
    import errno

    from app import storage_capacity
    from scripts.production_preflight import _check_local_storage

    settings = client.app.state.settings
    storage = client.app.state.storage
    room = [2**36, 100000]
    monkeypatch.setattr(storage_capacity, "available", lambda root: tuple(room))
    url = f"/api/repertoire/{ensemble['repertoire']['id']}/scores/presign"
    payload = b"%PDF-test"
    body = {
        "filename": "part.pdf",
        "contentType": "application/pdf",
        "sizeBytes": len(payload),
        "kind": "part",
    }
    headers = auth(ensemble["leader"]["accessToken"])
    target = client.post(url, headers=headers, json=body).json()

    def upload():
        return client.put(target["uploadUrl"], content=payload, headers=target["headers"])

    def complete():
        return client.post(
            f"/api/scores/{target['scoreId']}/complete", headers=headers, json={"sizeBytes": len(payload)}
        )

    if failure != "copy":
        index = int(failure == "files")
        saved = room[index]
        room[index] = 0
        with pytest.raises(RuntimeError, match="available/required"):
            _check_local_storage(settings)
        assert client.get("/api/health").status_code == 503
        assert client.post(url, headers=headers, json=body).status_code == 507
        assert upload().status_code == 507
        assert not storage.exists(target["storageKey"], len(payload))
        room[index] = saved
    assert upload().status_code == 204
    if failure == "copy":

        def no_space(*args: object, **kwargs: object) -> None:
            raise OSError(errno.ENOSPC, "full")

        with monkeypatch.context() as patch:
            patch.setattr("app.storage.shutil.copyfile", no_space)
            assert complete().status_code == 507
    else:
        room[index] = 0
        assert complete().status_code == 507
        room[index] = saved
    assert not list(storage.temporary_root.glob("*.part"))
    assert storage.exists(target["storageKey"], len(payload))
    assert client.get(f"/api/scores/{target['scoreId']}", headers=headers).status_code == 404
    assert client.get("/api/health").status_code == 200
    assert complete().status_code == 200
    assert complete().status_code == 200
