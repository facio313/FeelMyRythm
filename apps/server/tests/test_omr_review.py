import gzip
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
