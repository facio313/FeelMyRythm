import gzip
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import event, func, select

from app.models import PracticeAccompanimentSource, ScoreAccompaniment, SharedPracticeVersion
from app.routers import practice_versions

from .conftest import auth, tempo_map
from .test_scores_logs_musicxml import _uploaded_score


def test_distinguishes_version_insert_from_source_insert_conflicts(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    owner = auth(ensemble["owner"]["accessToken"])
    piece = ensemble["repertoire"]["id"]
    score = _uploaded_score(client, ensemble)["id"]
    path = f"/api/scores/{score}/practice-versions"
    assert client.put(
        f"/api/repertoire/{piece}/tempomap",
        headers=owner,
        json={"expectedRevision": 0, "data": tempo_map(piece)},
    ).is_success
    payload = {
        "name": "Take",
        "tempoMapRevision": 1,
        "startMeasure": 1,
        "withCountIn": False,
        "selectedPartIds": [],
        "expectedMeasureMapRevision": 0,
        "expectedMeasureMapId": None,
    }
    for patch, code in (
        ({"tempoMapRevision": 2}, "practice_tempo_changed"),
        ({"expectedMeasureMapRevision": 1}, "practice_mapping_changed"),
        ({"approvedJobId": "old", "selectedPartIds": ["P1"]}, "practice_audio_changed"),
    ):
        result = client.post(path, headers=owner, json={**payload, **patch})
        assert result.status_code == 409
        assert result.json()["detail"]["code"] == code

    saved = client.post(path, headers=owner, json=payload).json()
    with monkeypatch.context() as replace:
        replace.setattr(practice_versions, "uuid4", lambda: UUID(saved["id"]))
        duplicate = client.post(path, headers=owner, json=payload)
    assert duplicate.status_code == 409
    assert duplicate.json()["detail"]["code"] == "practice_version_conflict"

    xml = gzip.compress(
        b'<score-partwise><part-list><score-part id="P1"><part-name>Test</part-name>'
        b'</score-part></part-list><part id="P1"/></score-partwise>'
    )
    assert isinstance(client.app, FastAPI)
    with client.app.state.database.session_factory() as db:
        db.add(ScoreAccompaniment(score_id=score, approved_job_id="current", approved_xml=xml))
        db.add(PracticeAccompanimentSource(id="prior", score_id=score, job_id="prior", music_xml=xml))
        db.commit()

    def duplicate_source(_mapper: object, _conn: object, row: PracticeAccompanimentSource) -> None:
        row.id = "prior"

    accompaniment = {**payload, "approvedJobId": "current", "selectedPartIds": ["P1"]}
    event.listen(PracticeAccompanimentSource, "before_insert", duplicate_source)
    try:
        source_conflict = client.post(path, headers=owner, json=accompaniment)
    finally:
        event.remove(PracticeAccompanimentSource, "before_insert", duplicate_source)
    assert source_conflict.status_code == 409
    assert source_conflict.json()["detail"]["code"] == "practice_source_changed"
    assert client.get(path, headers=owner).json() == [saved]
    assert client.post(path, headers=owner, json=accompaniment).status_code == 201


def test_group_versions_pin_settings_and_approved_audio_until_explicit_withdrawal(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    leader, member, outsider = (
        auth(ensemble[role]["accessToken"]) for role in ("leader", "member", "outsider")
    )
    score_id = _uploaded_score(client, ensemble)["id"]
    score = f"/api/scores/{score_id}"
    versions = f"{score}/practice-versions"
    repertoire = ensemble["repertoire"]["id"]
    tempo = f"/api/repertoire/{repertoire}/tempomap"
    assert client.put(
        tempo, headers=leader, json={"expectedRevision": 0, "data": tempo_map(repertoire)}
    ).is_success
    region = {"measureNumber": 4, "page": 2, "rect": {"x": 0.15, "y": 0.3, "w": 0.75, "h": 0.11}}
    mapping = {"measureNumberOffset": 1, "regions": [region], "expectedRevision": 0}
    old_map = client.put(score + "/measure-map", headers=leader, json=mapping).json()
    assert client.delete(score + "/measure-map", headers=leader).status_code == 204
    new_map = client.put(score + "/measure-map", headers=leader, json=mapping).json()
    assert old_map["revision"] == new_map["revision"] and old_map["id"] != new_map["id"]
    body = {
        "name": "  Second movement  ",
        "tempoMapRevision": 1,
        "startMeasure": 3,
        "withCountIn": False,
        "selectedPartIds": ["P2"],
        "expectedMeasureMapRevision": 1,
        "expectedMeasureMapId": new_map["id"],
        "approvedJobId": "job-1",
    }

    def draft(job_id: str, xml: str) -> None:
        with client.app.state.database.session_factory() as db:
            row = db.get(ScoreAccompaniment, score_id)
            if row is None:
                row = ScoreAccompaniment(score_id=score_id)
                db.add(row)
            row.draft_job_id, row.draft_xml = job_id, gzip.compress(xml.encode())
            db.commit()

    def approve(job: str | None, previous: str | None) -> None:
        result = client.put(
            score + "/accompaniment",
            headers=leader,
            json={"draftJobId": job, "expectedApprovedJobId": previous},
        )
        assert result.status_code == 204, result.text

    first = (
        '<score-partwise><part-list><score-part id="P2"><part-name>First</part-name>'
        '</score-part></part-list><part id="P2"/></score-partwise>'
    )
    second = first.replace("First", "Second")
    draft("job-1", first)
    assert client.post(versions, headers=leader, json=body).status_code == 409
    approve("job-1", None)
    missing = client.post(versions, headers=leader, json={**body, "selectedPartIds": ["P9"]})
    assert missing.status_code == 422
    assert missing.json()["detail"]["code"] == "practice_missing_part"
    assert (
        client.post(
            versions, headers=leader, json={**body, "expectedMeasureMapId": old_map["id"]}
        ).status_code
        == 409
    )
    assert client.post(versions, headers=member, json=body).status_code == 403
    assert client.post(versions, headers=leader, json={**body, "startMeasure": 999}).status_code == 422
    assert (
        client.post(versions, headers=leader, json={**body, "expectedMeasureMapRevision": 0}).status_code
        == 409
    )
    for percent in (24, 101, 50.5, True):
        assert (
            client.post(versions, headers=leader, json={**body, "practiceSpeedPercent": percent}).status_code
            == 422
        )
    for invalid_tuning in (0, 441.5, "442", True, None):
        result = client.post(versions, headers=leader, json={**body, "concertAHz": invalid_tuning})
        assert result.status_code == 422
    loop = {"startMeasure": 3, "endMeasure": 5, "times": 2}
    for invalid in (
        {**loop, "endMeasure": 33},
        {**loop, "startMeasure": 4},
        {**loop, "endMeasure": 2},
        {**loop, "times": 0},
        {**loop, "times": 9},
        {**loop, "times": True},
    ):
        assert (
            client.post(versions, headers=leader, json={**body, "practiceLoop": invalid}).status_code == 422
        )
    saved = client.post(
        versions,
        headers=leader,
        json={**body, "practiceSpeedPercent": 75, "practiceLoop": loop, "concertAHz": 443},
    )
    assert saved.status_code == 201, saved.text
    old = versions + "/" + saved.json()["id"]
    duplicate = client.post(versions, headers=leader, json={**body, "name": "Morning practice"})
    assert duplicate.status_code == 201
    assert duplicate.json()["concertAHz"] == 440
    assert duplicate.json()["practiceSpeedPercent"] == 100
    assert duplicate.json()["practiceLoop"] is None
    assert saved.json()["practiceLoop"] == loop
    assert client.get(old, headers=member).json()["practiceLoop"] == loop
    with client.app.state.database.session_factory() as db:
        assert db.scalar(select(func.count()).select_from(PracticeAccompanimentSource)) == 1
    assert client.delete(versions + "/" + duplicate.json()["id"], headers=leader).status_code == 204
    assert client.get(versions, headers=member).json() == [saved.json()]
    assert client.get(old, headers=outsider).status_code == 403
    assert client.get(old).status_code == 401
    assert client.delete(old, headers=member).status_code == 403
    assert client.put(
        tempo,
        headers=leader,
        json={"expectedRevision": 1, "data": tempo_map(repertoire, revision=1, total_measures=2)},
    ).is_success
    assert client.put(
        score + "/measure-map",
        headers=leader,
        json={"expectedRevision": 1, "regions": [], "measureNumberOffset": 0},
    ).is_success
    draft("job-2", second)
    approve("job-2", "job-1")
    previous = client.get(old, headers=member).json()
    assert previous["name"] == "Second movement"
    assert previous["concertAHz"] == 443
    assert previous["practiceSpeedPercent"] == 75
    assert previous["startMeasure"] == 3 and not previous["withCountIn"] and previous["tempoMapRevision"] == 1
    assert (
        previous["measureMap"]["regions"] == [region] and previous["measureMap"]["measureNumberOffset"] == 1
    )
    assert previous["selectedPartIds"] == ["P2"] and previous["accompaniment"] == {
        "jobId": "job-1",
        "musicXml": first,
    }
    new = client.post(
        versions, headers=leader, json={**body, "expectedMeasureMapRevision": 2, "approvedJobId": "job-2"}
    )
    assert new.status_code == 201
    latest = versions + "/" + new.json()["id"]
    assert client.get(latest, headers=member).json()["accompaniment"]["musicXml"] == second
    approve(None, "job-2")
    for path, job in [(old, "job-1"), (latest, "job-2")]:
        unavailable = client.get(path, headers=member).json()
        assert unavailable["approvedJobId"] == job and unavailable["accompaniment"] is None
    assert client.delete(old, headers=leader).status_code == 204
    assert client.get(old, headers=member).status_code == 404
    assert client.delete(score, headers=leader).status_code == 204
    with client.app.state.database.session_factory() as db:
        assert db.scalar(select(func.count()).select_from(SharedPracticeVersion)) == 0
        assert db.scalar(select(func.count()).select_from(PracticeAccompanimentSource)) == 0
