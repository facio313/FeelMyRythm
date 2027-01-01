import gzip
import json
from typing import Any
from xml.etree import ElementTree

import pytest
from fastapi.testclient import TestClient

from app.models import ScoreAccompaniment
from app.omr_review import review_candidate

from .conftest import auth, tempo_map
from .test_scores_logs_musicxml import _uploaded_score


def _meter(num: int, divisions: int = 2) -> str:
    return f"<attributes><divisions>{divisions}</divisions><time><beats>{num}</beats><beat-type>4</beat-type></time></attributes>"


def _note(duration: int, *, release: int | None = None, tags: str = "") -> str:
    attr = f' release="{release}"' if release is not None else ""
    return f"<note{attr}>{tags}<pitch><step>B</step><alter>-1</alter><octave>4</octave></pitch><duration>{duration}</duration><voice>3</voice><staff>2</staff></note>"


def _source(measures: str) -> bytes:
    return (
        '<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list>'
        f'<part id="P">{measures}</part></score-partwise>'
    ).encode()


def _bar(num: int, events: str) -> str:
    return f'<measure number="{num}">{events}</measure>'


def test_review_tracks_written_cursor_divisions_chords_existing_releases_and_meter_changes() -> None:
    # A one-quarter pickup, a three-quarter measure with two voices, an authored release, then 2/4.
    pickup = '<measure number="0" implicit="yes">' + _meter(4) + _note(2) + "</measure>"
    events = (
        _meter(3, 4)
        + _note(12)
        + "<backup><duration>12</duration></backup><forward><duration>10</duration></forward>"
        + _note(4)
        + _note(4, release=-3, tags="<chord/>")
    )
    xml = _source(pickup + _bar(1, events) + _bar(2, _meter(2, 8) + _note(20)))
    raw = review_candidate("review-id", gzip.compress(xml), trim=False)
    assert raw.music_xml.encode() == xml and not raw.trim_measure_overruns and len(raw.review_messages) == 3
    changed = review_candidate("review-id", gzip.compress(xml), trim=True)
    assert changed.trim_measure_overruns and changed.review_messages == raw.review_messages
    assert all(
        "성부 3" in message and "보표 2" in message and "B♭4" in message
        for message in changed.review_messages
    )
    assert "2마디" in changed.review_messages[0] and "시작 2.5, 길이 1 → 0.5" in changed.review_messages[0]
    assert "기존 release" in changed.review_messages[1]
    assert "3마디" in changed.review_messages[2] and "2.5 → 2" in changed.review_messages[2]
    before = ElementTree.fromstring(xml).findall(".//note")
    after = ElementTree.fromstring(changed.music_xml).findall(".//note")
    assert [n.get("release") for n in after] == [None, None, "-2", "-3", "-4"]
    assert [n.findtext("duration") for n in after] == [n.findtext("duration") for n in before]


@pytest.mark.parametrize(
    ("events", "problem"),
    [
        ("<forward><duration>6</duration></forward>" + _note(2), "경계 뒤"),
        (_note(8, tags='<tie type="start"/>'), "붙임줄"),
        (_note(2, release=-4), "종료"),
        (_note(2, release=0, tags='<tie type="start"/>'), "붙임줄"),
    ],
)
def test_ambiguous_or_unplayable_note_is_reported_and_cannot_be_automatically_released(
    events: str, problem: str
) -> None:
    xml = _source(_bar(1, _meter(3) + events))
    source = gzip.compress(xml)
    raw = review_candidate("job", source, trim=False)
    assert raw.music_xml.encode() == xml and problem in " ".join(raw.review_messages)
    with pytest.raises(ValueError, match=problem):
        review_candidate("job", source, trim=True)


@pytest.mark.parametrize("replace_file_first", [False, True])
def test_replace_timing_as_a_separate_source_retains_versions_until_explicit_withdrawal(
    client: TestClient, ensemble: dict[str, Any], replace_file_first: bool
) -> None:
    leader, member = (auth(ensemble[role]["accessToken"]) for role in ("leader", "member"))
    score = _uploaded_score(client, ensemble)["id"]
    path = f"/api/scores/{score}/accompaniment"
    versions = f"/api/scores/{score}/practice-versions"
    repertoire = ensemble["repertoire"]["id"]
    xml = _source(_bar(1, _meter(3) + _note(7)))
    with client.app.state.database.session_factory() as db:
        db.add(ScoreAccompaniment(score_id=score, draft_job_id="job", draft_xml=gzip.compress(xml)))
        db.commit()
    review = {"tempoMapRevision": 0, "measureMapRevision": 0, "checkedParts": [1]}
    approval = {
        "draftJobId": "job",
        "expectedApprovedJobId": None,
        "preserveVersions": True,
        "review": review,
    }
    assert client.put(
        f"/api/repertoire/{repertoire}/tempomap",
        headers=leader,
        json={"expectedRevision": 0, "data": tempo_map(repertoire)},
    ).is_success
    assert client.put(path, headers=leader, json=approval).status_code == 409
    review["tempoMapRevision"] = 1
    review["measureMapRevision"] = 9
    assert client.put(path, headers=leader, json=approval).status_code == 409
    review["measureMapRevision"] = 0
    assert client.put(path, headers=leader, json=approval).status_code == 204
    first = client.get(path, headers=member).json()
    assert first["musicXml"] == xml.decode()
    assert first["review"] == review
    body = {
        "name": "Original",
        "tempoMapRevision": 1,
        "startMeasure": 1,
        "withCountIn": True,
        "selectedPartIds": ["P"],
        "expectedMeasureMapRevision": 0,
        "expectedMeasureMapId": None,
        "approvedJobId": "job",
    }
    saved = client.post(versions, headers=leader, json=body)
    assert saved.status_code == 201, saved.text
    old = versions + "/" + saved.json()["id"]
    linked = {old: first}
    current_id = "job"
    if replace_file_first:
        replacement = _source(_bar(1, _meter(3) + _note(4)))
        shared = client.put(
            path + "/file",
            headers={**leader, "Content-Type": "application/vnd.recordare.musicxml+xml"},
            params={
                "filename": "연습.musicxml",
                "expectedApprovedJobId": "job",
                "review": json.dumps(review),
            },
            content=replacement,
        )
        assert shared.status_code == 200, shared.text
        current_id = shared.json()["approvedJobId"]
        current = client.get(path, headers=member).json()
        assert current["musicXml"] == replacement.decode() and current["review"] == review
        version = client.post(
            versions, headers=leader, json={**body, "name": "Separate file", "approvedJobId": current_id}
        )
        assert version.status_code == 201, version.text
        linked[versions + "/" + version.json()["id"]] = current
        conflict = client.put(path, headers=leader, json={**approval, "expectedApprovedJobId": "job"})
        assert (
            conflict.status_code == 409 and conflict.json()["detail"] == "accompaniment changed since review"
        )
        assert client.get(path, headers=member).json() == current
    assert (
        client.put(
            path,
            headers=leader,
            json={**approval, "expectedApprovedJobId": current_id, "trimMeasureOverruns": True},
        ).status_code
        == 204
    )
    second = client.get(path, headers=member).json()
    assert second["jobId"] not in {"job", current_id}
    assert second["trimMeasureOverruns"]
    assert ElementTree.fromstring(second["musicXml"]).findtext(".//note/duration") == "7"
    assert ElementTree.fromstring(second["musicXml"]).find(".//note[@release='-1']") is not None
    for item, source in linked.items():
        assert client.get(item, headers=member).json()["accompaniment"] == source
    updated = client.post(
        versions, headers=leader, json={**body, "name": "Trimmed", "approvedJobId": second["jobId"]}
    )
    assert updated.status_code == 201, updated.text
    linked[versions + "/" + updated.json()["id"]] = second
    expected = {"Original", "Trimmed"}
    if replace_file_first:
        expected.add("Separate file")
    assert set(client.get(path + "/status", headers=leader).json()["linkedVersions"]) == expected
    assert "linkedVersions" not in client.get(path + "/status", headers=member).json()
    assert (
        client.put(
            path, headers=leader, json={"draftJobId": None, "expectedApprovedJobId": second["jobId"]}
        ).status_code
        == 204
    )
    for item in linked:
        assert client.get(item, headers=member).json()["accompaniment"] is None


def test_other_leader_edits_require_a_fresh_tempo_and_measure_review(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    leader, editor, member = (auth(ensemble[key]["accessToken"]) for key in ("leader", "outsider", "member"))
    assert (
        client.post(
            f"/api/groups/{ensemble['group']['id']}/members",
            headers=auth(ensemble["owner"]["accessToken"]),
            json={"email": ensemble["outsider"]["user"]["email"], "role": "leader"},
        ).status_code
        == 201
    )
    score = _uploaded_score(client, ensemble)["id"]
    base = f"/api/scores/{score}"
    path = base + "/accompaniment"
    song = ensemble["repertoire"]["id"]
    xml = _source(_bar(1, _meter(4) + _note(4)))
    review = {"tempoMapRevision": 0, "measureMapRevision": 0, "checkedParts": [1]}

    def publish(expected: str | None = None) -> None:
        response = client.put(
            path + "/file",
            headers={**leader, "Content-Type": "application/vnd.recordare.musicxml+xml"},
            params={"filename": "연습.musicxml", "review": json.dumps(review)},
            content=xml,
        )
        if expected is None:
            assert response.status_code == 200, response.text
            assert client.get(path, headers=member).json()["review"] == review
        else:
            assert response.status_code == 409 and response.json()["detail"] == expected
            assert client.get(path, headers=member).json() is None

    for revision in (0, 1):
        tempo = tempo_map(song, revision)
        if revision:
            tempo["sections"][0]["timeSignature"]["num"] = 3
        saved = client.put(
            f"/api/repertoire/{song}/tempomap",
            headers=editor,
            json={"expectedRevision": revision, "data": tempo},
        )
        assert saved.status_code == 200, saved.text
        publish("score or tempo map changed since accompaniment review")
        review["tempoMapRevision"] = revision + 1
    for revision in (0, 1):
        saved = client.put(
            base + "/measure-map",
            headers=editor,
            json={"expectedRevision": revision, "measureNumberOffset": revision, "regions": []},
        )
        assert saved.status_code == 200, saved.text
        publish("score or tempo map changed since accompaniment review")
        review["measureMapRevision"] = revision + 1
    publish()


def test_approved_release_survives_new_draft_and_cannot_change_in_place(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    leader, member = (auth(ensemble[role]["accessToken"]) for role in ("leader", "member"))
    score = _uploaded_score(client, ensemble)["id"]
    path = f"/api/scores/{score}/accompaniment"
    versions = f"/api/scores/{score}/practice-versions"
    repertoire = ensemble["repertoire"]["id"]
    assert client.put(
        f"/api/repertoire/{repertoire}/tempomap",
        headers=leader,
        json={"expectedRevision": 0, "data": tempo_map(repertoire)},
    ).is_success
    xml = _source(_bar(1, _meter(3) + _note(7)))
    with client.app.state.database.session_factory() as db:
        db.add(ScoreAccompaniment(score_id=score, draft_job_id="job", draft_xml=gzip.compress(xml)))
        db.commit()
    query = {"draftJobId": "job", "trimMeasureOverruns": True}
    assert client.get(path, params=query, headers=member).status_code == 403
    preview = client.get(path, params=query, headers=leader).json()
    assert preview["trimMeasureOverruns"] and 'release="-1"' in preview["musicXml"]
    assert client.get(path, headers=member).json() is None
    assert client.get(path, headers=leader, params={"draftJobId": "job"}).json()["musicXml"] == xml.decode()
    approval = {**query, "expectedApprovedJobId": None}
    assert client.put(path, headers=member, json=approval).status_code == 403
    assert client.put(path, headers=leader, json=approval).status_code == 204
    assert client.put(path, headers=leader, json=approval).status_code == 204
    assert client.get(path, headers=member).json() == preview
    body = {
        "name": "Reviewed",
        "tempoMapRevision": 1,
        "startMeasure": 1,
        "withCountIn": True,
        "selectedPartIds": ["P"],
        "expectedMeasureMapRevision": 0,
        "expectedMeasureMapId": None,
        "approvedJobId": "job",
    }
    saved = client.post(versions, headers=leader, json=body)
    assert saved.status_code == 201, saved.text
    old = versions + "/" + saved.json()["id"]
    assert (
        client.put(
            path,
            headers=leader,
            json={**approval, "expectedApprovedJobId": "job", "trimMeasureOverruns": False},
        ).status_code
        == 409
    )
    with client.app.state.database.session_factory() as db:
        asset = db.get(ScoreAccompaniment, score)
        assert asset and gzip.decompress(asset.draft_xml) == xml
        asset.draft_job_id = "next"
        db.commit()
    assert (
        client.put(
            path, headers=leader, json={"draftJobId": "next", "expectedApprovedJobId": "job"}
        ).status_code
        == 204
    )
    assert client.get(path, headers=member).json() == {"jobId": "next", "musicXml": xml.decode()}
    assert client.get(old, headers=member).json()["accompaniment"] == preview
    assert (
        client.put(
            path, headers=leader, json={"draftJobId": None, "expectedApprovedJobId": "next"}
        ).status_code
        == 204
    )
    assert client.get(old, headers=member).json()["accompaniment"] is None
