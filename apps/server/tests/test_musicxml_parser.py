from __future__ import annotations

import io
import zipfile
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.musicxml import parse_musicxml_draft
from app.schemas import MusicXmlDraftOut, TempoMapData

FIXTURE_ROOT = Path(__file__).parent / "fixtures" / "musicxml"


def _parse_fixture(name: str) -> dict[str, Any]:
    content = (FIXTURE_ROOT / name).read_bytes()
    return parse_musicxml_draft(content, name, 1_000_000)


@pytest.mark.parametrize("index", [0, 1, 2])
def test_empty_timewise_measure_never_shifts_the_following_music(index: int) -> None:
    bars = ['<measure><part id="A"><sound tempo="90"/></part></measure>'] * 3
    bars[index] = "<measure/>"
    content = "<score-timewise>" + "".join(bars) + "</score-timewise>"
    with pytest.raises(ValueError, match=f"{index + 1}마디에 파트 정보"):
        parse_musicxml_draft(content.encode(), "study.xml", 1_000_000)


@pytest.mark.parametrize("index", [0, 1, 2])
def test_partial_timewise_gap_identifies_the_silent_part_and_position(index: int) -> None:
    bars = ['<measure><part id="A"/><part id="B"/></measure>'] * 3
    bars[index] = '<measure><part id="A"/></measure>'
    content = "<score-timewise>" + "".join(bars) + "</score-timewise>"
    draft = parse_musicxml_draft(content.encode(), "study.xml", 1_000_000)
    assert draft["totalMeasures"] == 3
    assert any(f"B 파트의 누락 마디 1개(순서 {index + 1}마디)" in text for text in draft["warnings"])


def test_aligned_secondary_part_warns_at_the_written_position_of_an_ignored_mark() -> None:
    content = """<score-partwise>
    <part id="A"><measure number="0"/><measure number="2"/><measure number="4"/></part>
    <part id="B"><measure number="0"/><measure number="4"><sound tempo="132"/></measure></part>
    </score-partwise>"""
    draft = parse_musicxml_draft(content.encode(), "study.xml", 1_000_000)
    assert [s["bpm"] for s in draft["sections"]] == [100]
    assert any("B 파트의 누락 마디 1개(순서 2마디)" in text for text in draft["warnings"])
    assert any("3마디의 B 파트에 다른 템포" in text for text in draft["warnings"])


@pytest.mark.parametrize("compressed", [False, True])
def test_utf8_score_labels_and_first_mismatch_are_preserved(compressed: bool) -> None:
    xml = '<score-partwise><movement-title>연습</movement-title><part id="A"><measure number="1"/><measure number="3"/></part><part id="B"><measure number="1"/><measure number="2"/></part></score-partwise>'

    def parse(encoding: str) -> dict[str, Any]:
        raw = xml.encode(encoding)
        if compressed:
            stream = io.BytesIO()
            with zipfile.ZipFile(stream, "w") as archive:
                archive.writestr("score.musicxml", raw)
            raw = stream.getvalue()
        return parse_musicxml_draft(raw, "study.mxl" if compressed else "study.musicxml", 1_000_000)

    for encoding in ("utf-8", "utf-8-sig"):
        draft = parse(encoding)
        assert draft["title"] == "연습" and draft["totalMeasures"] == 2
        assert any("순서 2마디" in text for text in draft["warnings"])
    with pytest.raises(ValueError, match="UTF-8"):
        parse("utf-16")


@pytest.mark.parametrize("compression", [zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED])
def test_mxl_rejects_overcompressed_source_but_accepts_its_stored_copy(compression: int) -> None:
    xml = b" " * 120_000 + b'<score-partwise><part id="P"><measure number="1"/></part></score-partwise>'
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", compression) as archive:
        archive.writestr("score.xml", xml)
    if compression == zipfile.ZIP_DEFLATED:
        with pytest.raises(ValueError, match="100배"):
            parse_musicxml_draft(stream.getvalue(), "study.mxl", 1_000_000)
    else:
        draft = parse_musicxml_draft(stream.getvalue(), "study.mxl", 1_000_000)
        assert draft["totalMeasures"] == 1


def test_sparse_first_part_keeps_written_order_and_prefers_existing_directions() -> None:
    draft = _parse_fixture("sparse-parts.musicxml")
    assert draft["totalMeasures"] == 3
    assert [s["bpm"] for s in draft["sections"]] == [120, 72, 96]
    assert any("aligned by" in warning for warning in draft["warnings"])


@pytest.mark.parametrize("order", [("1", "1"), ("3", "1"), ("1", "9")])
def test_ambiguous_sparse_parts_do_not_move_notes_to_guessed_bars(order: tuple[str, str]) -> None:
    a, b = order
    xml = f'<score-partwise><part id="P1"><measure number="{a}"/><measure number="{b}"/></part><part id="P2"><measure number="1"/><measure number="2"/><measure number="3"/></part></score-partwise>'
    draft = parse_musicxml_draft(xml.encode(), "ambiguous.musicxml", 1_000_000)
    assert draft["totalMeasures"] == 2
    assert any("first part was used" in warning for warning in draft["warnings"])


@pytest.mark.parametrize(
    ("manifest", "message"),
    [
        (b'<container><rootfile full-path="missing.xml"/></container>', "does not contain its score"),
        (b"<container>", "invalid MXL container"),
        (b" " * (64 * 1024 + 1), "unsafe MXL entry"),
    ],
)
def test_alias_rejects_invalid_manifest_instead_of_reading_another_score(
    manifest: bytes, message: str
) -> None:
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        archive.writestr("other.musicxml", (FIXTURE_ROOT / "tempo-pickup.musicxml").read_bytes())
        archive.writestr("META-INF/container.xml", manifest)
    with pytest.raises(ValueError, match=message):
        parse_musicxml_draft(data.getvalue(), "score.musicmxl", 1_000_000)


def _validate_as_tempo_map(draft: dict[str, Any]) -> TempoMapData:
    payload = {
        "id": "fixture-map",
        "repertoireItemId": "fixture-repertoire",
        "revision": 0,
        "totalMeasures": draft["totalMeasures"],
        "sections": draft["sections"],
        "jumps": draft["jumps"],
        "countIn": draft["countIn"],
    }
    if "anacrusis" in draft:
        payload["anacrusis"] = draft["anacrusis"]
    return TempoMapData.model_validate(payload)


def test_pickup_tempo_and_meter_changes_form_valid_sections() -> None:
    draft = _parse_fixture("tempo-pickup.musicxml")

    assert draft["title"] == "Pickup Study"
    assert draft["totalMeasures"] == 4
    assert draft["anacrusis"] == {"beats": 1}
    assert draft["sections"] == [
        {
            "id": "section-1",
            "startMeasure": 1,
            "endMeasure": 2,
            "timeSignature": {"num": 4, "denom": 4},
            "bpm": 120.0,
            "beatUnit": "quarter",
        },
        {
            "id": "section-2",
            "startMeasure": 3,
            "endMeasure": 4,
            "timeSignature": {"num": 6, "denom": 8},
            "bpm": 72.0,
            "beatUnit": "dottedQuarter",
        },
    ]
    assert draft["warnings"] == []
    assert MusicXmlDraftOut.model_validate(draft).model_dump(by_alias=True)["anacrusis"] == {"beats": 1}
    _validate_as_tempo_map(draft)


def test_volta_endings_extend_the_repeat_for_each_pass() -> None:
    draft = _parse_fixture("volta.musicxml")

    assert draft["jumps"] == [
        {
            "type": "repeat",
            "startMeasure": 1,
            "endMeasure": 4,
            "times": 2,
            "endings": [
                {"measures": [3, 3], "forPass": [1]},
                {"measures": [4, 4], "forPass": [2]},
            ],
        }
    ]
    _validate_as_tempo_map(draft)


def test_da_capo_al_fine_is_mapped_to_core_navigation() -> None:
    draft = _parse_fixture("dc-al-fine.musicxml")

    assert draft["jumps"] == [{"type": "dc", "atMeasure": 6, "alFine": 3}]
    _validate_as_tempo_map(draft)


def test_dal_segno_al_coda_is_mapped_to_core_navigation() -> None:
    draft = _parse_fixture("ds-al-coda.musicxml")

    assert draft["jumps"] == [
        {
            "type": "ds",
            "atMeasure": 6,
            "segnoMeasure": 2,
            "alCoda": True,
        },
        {"type": "coda", "toCodaMeasure": 4, "codaMeasure": 7},
    ]
    _validate_as_tempo_map(draft)


def test_standalone_sound_and_named_barline_markers() -> None:
    draft = _parse_fixture("barline-navigation.musicxml")
    assert draft["jumps"] == [
        {"type": "ds", "atMeasure": 3, "segnoMeasure": 1, "alCoda": True},
        {"type": "coda", "toCodaMeasure": 2, "codaMeasure": 4},
    ]
    _validate_as_tempo_map(draft)


def test_oversized_ending_ranges_and_conflicting_words_are_not_expanded() -> None:
    xml = b"""<score-partwise><part id="p"><measure>
        <direction><direction-type><segno/></direction-type><sound segno="s" time-only="2"/></direction>
        <barline><ending type="start" number="1-9999999999"/></barline></measure>
        <measure><direction><direction-type><words>D.C. or D.S.</words></direction-type></direction></measure>
        <measure><sound dalsegno="s"/></measure></part></score-partwise>"""
    draft = parse_musicxml_draft(xml, "test.musicxml", 1_000_000)
    assert draft["jumps"] == []
    warnings = " ".join(draft["warnings"])
    assert "volta ending exceeds supported" in warnings
    assert "unsupported navigation words" in warnings
    assert "pass-conditional navigation" in warnings


def test_conflicting_directions_on_one_bar_are_not_executed_in_document_order() -> None:
    xml = b"""<score-partwise><part id="p"><measure><sound segno="s"/></measure>
        <measure><direction><sound dacapo="yes"/></direction>
        <direction><sound dalsegno="s"/></direction></measure></part></score-partwise>"""
    draft = parse_musicxml_draft(xml, "test.musicxml", 100_000)
    assert draft["jumps"] == []
    assert "simultaneous D.C. and D.S." in " ".join(draft["warnings"])


def test_ambiguous_or_conditional_navigation_is_warned_and_not_guessed() -> None:
    draft = _parse_fixture("ambiguous-navigation.musicxml")

    assert draft["jumps"] == []
    warnings = "\n".join(draft["warnings"])
    assert "pass-conditional navigation is unsupported" in warnings
    assert "sound forward-repeat is unsupported" in warnings
    assert "Coda target is missing or ambiguous" in warnings
    assert "Segno target is missing or ambiguous" in warnings
    assert "Coda markers are not attached" in warnings
    assert "Segno marker is not attached" in warnings
    _validate_as_tempo_map(draft)


def test_musicxml_draft_openapi_marks_anacrusis_optional_and_nullable(
    client: TestClient,
) -> None:
    document = client.get("/openapi.json").json()
    schema = document["components"]["schemas"]["MusicXmlDraftOut"]

    assert "anacrusis" not in schema["required"]
    assert schema["properties"]["anacrusis"]["anyOf"] == [
        {"$ref": "#/components/schemas/TempoMapAnacrusis"},
        {"type": "null"},
    ]


@pytest.mark.parametrize(("a", "b"), [("a", "b"), ("b", "a"), ("a", "a")])
def test_same_position_ds_requires_consistent_target(a: str, b: str) -> None:
    data = (
        '<score-partwise><part><measure><sound segno="a"/></measure><measure><sound segno="b"/></measure>'
        f'<measure><sound dalsegno="{a}"/><sound dalsegno="{b}"/></measure></part></score-partwise>'
    ).encode()
    draft = parse_musicxml_draft(data, "test.musicxml", 10000)
    if a == b:
        assert draft["jumps"] == [{"type": "ds", "atMeasure": 3, "segnoMeasure": 1}]
    else:
        assert draft["jumps"] == []
        assert "D.S. a / D.S. b" in " ".join(draft["warnings"])


@pytest.mark.parametrize(
    "other,warning",
    [
        ('<sound tempo="98"/>', False),
        ('<sound tempo="98"/><barline><repeat direction="backward"/></barline>', True),
        ('<sound tempo="110"/>', True),
    ],
)
def test_secondary_part_directions_never_override_the_primary_part(other: str, warning: bool) -> None:
    data = (
        '<score-partwise><part id="P1"><measure><sound tempo="98"/></measure></part>'
        f'<part id="P2"><measure>{other}</measure></part></score-partwise>'
    ).encode()
    draft = parse_musicxml_draft(data, "test.musicxml", 10000)
    assert [section["bpm"] for section in draft["sections"]] == [98]
    assert draft["jumps"] == []
    assert ("1마디의 P2" in " ".join(draft["warnings"])) == warning


def test_diagnostics_describe_retained_tempo_and_non_primary_directions() -> None:
    data = (
        b'<score-partwise><part id="P1"><measure><attributes><divisions>1</divisions></attributes>'
        b'<direction><offset>1</offset><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>98</per-minute></metronome></direction-type><sound tempo="92"/></direction>'
        b'<sound tempo="126"/><note><rest/><duration>1</duration></note></measure>'
        b"<measure><direction><direction-type><words>rit.</words></direction-type></direction></measure></part>"
        b'<part id="P2"><measure/><measure><sound tempo="150"/><barline><repeat direction="backward"/></barline></measure></part></score-partwise>'
    )
    draft = parse_musicxml_draft(data, "test.musicxml", 10000)
    assert [section["bpm"] for section in draft["sections"]] == [92]
    assert draft["jumps"] == []
    assert "anacrusis" not in draft
    warnings = " ".join(draft["warnings"])
    for text in (
        "92 BPM",
        "offset",
        "sound tempo used",
        "first used",
        "short measure",
        "explicit target",
        "2마디의 P2",
    ):
        assert text in warnings
