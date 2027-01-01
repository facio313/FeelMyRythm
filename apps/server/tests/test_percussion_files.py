import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.accompaniment_file import pack_companion_file
from app.omr_review import published_source

from .conftest import auth
from .test_accompaniment_files import MIME
from .test_scores_logs_musicxml import _uploaded_score

INSTRUMENT = '<score-instrument id="kit"><instrument-name>Kit</instrument-name></score-instrument>'
HIT = "<note><unpitched><display-step>D</display-step><display-octave>4</display-octave></unpitched><duration>1</duration></note>"


def _drums(
    key: str,
    *,
    note: str = HIT,
    controls: str = "",
    header: str = "",
    remap: str = "",
    timewise: bool = False,
) -> bytes:
    setup = f'<part-list><score-part id="P1"><part-name>Drums</part-name>{INSTRUMENT}<midi-instrument id="kit">{controls}<midi-unpitched>{key}</midi-unpitched></midi-instrument>{header}</score-part></part-list>'
    measure = f"<attributes><divisions>1</divisions></attributes>{remap}{note}"
    if timewise:
        return f'<score-timewise xmlns="urn:score">{setup}<measure number="1"><part id="P1">{measure}</part></measure></score-timewise>'.encode()
    return f'<score-partwise>{setup}<part id="P1"><measure number="1">{measure}</measure></part></score-partwise>'.encode()


def test_preserves_repeated_kit_and_attacks_before_a_kit_change() -> None:
    same = '<sound><midi-instrument id="kit"><midi-unpitched>39</midi-unpitched></midi-instrument></sound>'
    unsupported = '<sound><midi-instrument id="kit"><midi-bank>9</midi-bank></midi-instrument></sound>'
    for raw in (_drums("39", remap=same), _drums("39", note=HIT + unsupported + HIT)):
        result = pack_companion_file(bytearray(raw), "drums.xml", "source")
        assert published_source("source", result).music_xml.encode() == raw


def test_all_gm_keys_match_the_shared_browser_expectation() -> None:
    fixture = Path(__file__).parent / "fixtures" / "musicxml" / "basic-gm-drum-keys.json"
    expected = set(json.loads(fixture.read_text()))
    for midi in range(128):
        body = _drums(str(midi + 1))
        if midi in expected:
            result = pack_companion_file(bytearray(body), "kit.xml", "source")
            assert published_source("source", result).music_xml.encode() == body
        else:
            with pytest.raises(ValueError, match="MIDI 타악기"):
                pack_companion_file(bytearray(body), "kit.xml", "source")


def test_group_drum_file_preserves_hits_and_rejects_an_unsupported_only_replacement(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    score_id = _uploaded_score(client, ensemble)["id"]
    leader = auth(ensemble["leader"]["accessToken"])
    member = auth(ensemble["member"]["accessToken"])
    path = f"/api/scores/{score_id}/accompaniment"
    other = '<score-instrument id="other"><instrument-name>Rim</instrument-name></score-instrument>'
    explicit = HIT.replace("<duration>", '<instrument id="kit"/><duration>')
    good = _drums("+039", timewise=True, header=other, note=explicit + HIT)
    args = {"headers": {**leader, "Content-Type": MIME}, "params": {"filename": "drums.musicxml"}}
    share = client.put(path + "/file", content=good, **args)
    assert share.status_code == 200, share.text
    args["params"]["expectedApprovedJobId"] = share.json()["approvedJobId"]
    for invalid in [
        _drums("0"),
        _drums("129"),
        _drums("45.0"),
        _drums("43", header=other),
        _drums("43", header=INSTRUMENT, note=explicit),
        _drums(
            "43", header='<midi-instrument id="kit"><midi-unpitched>49</midi-unpitched></midi-instrument>'
        ),
        _drums("43", note=explicit.replace('id="kit"', 'id="other"')),
        _drums("43", note=explicit.replace("<unpitched>", '<instrument id="kit"/><unpitched>')),
        _drums("43", controls="<midi-channel>1</midi-channel>"),
        _drums("43", controls="<midi-program>2</midi-program>"),
        _drums("43", controls="<midi-bank>128</midi-bank>"),
        _drums(
            "43",
            timewise=True,
            remap='<sound><midi-instrument id="kit"><midi-bank>7</midi-bank></midi-instrument></sound>',
        ),
        _drums("43", note=HIT.replace("<unpitched>", "<cue/><unpitched>")),
    ]:
        response = client.put(path + "/file", content=invalid, **args)
        assert response.status_code == 422, response.text
    saved = client.get(path, headers=member)
    assert saved.status_code == 200
    assert saved.json()["musicXml"].encode() == good
