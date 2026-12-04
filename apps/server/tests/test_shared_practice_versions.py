import gzip
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.models import PracticeAccompanimentSource, ScoreAccompaniment, SharedPracticeVersion

from .conftest import auth, tempo_map
from .test_scores_logs_musicxml import _uploaded_score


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

    draft("job-1", "<first/>")
    assert client.post(versions, headers=leader, json=body).status_code == 409
    approve("job-1", None)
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
    draft("job-2", "<second/>")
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
        "musicXml": "<first/>",
    }
    new = client.post(
        versions, headers=leader, json={**body, "expectedMeasureMapRevision": 2, "approvedJobId": "job-2"}
    )
    assert new.status_code == 201
    latest = versions + "/" + new.json()["id"]
    assert client.get(latest, headers=member).json()["accompaniment"]["musicXml"] == "<second/>"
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
