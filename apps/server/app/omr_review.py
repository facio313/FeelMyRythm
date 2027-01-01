"""Review a playback-only note release without changing written durations or the source draft."""

import gzip
import io
import math
import re
from dataclasses import dataclass, field
from xml.etree.ElementTree import Element, tostring

from defusedxml import ElementTree

from .musicxml import NOTE_VALUE_QUARTERS, parse_musicxml_draft
from .musicxml_alignment import written_measure_axis
from .schemas import AccompanimentOut

MAX_XML = 8 * 1024 * 1024
# A raw XML document cannot begin with NUL. Only the server writes this storage envelope.
REVIEW_PREFIX = b"\x00FMR-OMR-RELEASE-1\n"
FILE_PREFIX = b"\x00FMR-FILE-1\n"
CHECKED_PREFIX = b"\x00FMR-OMR-CHECKED-1\n"
DECIMAL = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)")
EPSILON = 1e-8


@dataclass
class Review:
    changes: list[str] = field(default_factory=list)
    blockers: list[str] = field(default_factory=list)

    def append(self, message: str, *, blocker: bool = False) -> None:
        if len(self.changes) + len(self.blockers) >= 256:
            raise ValueError("확인이 필요한 음이 256개를 넘습니다. 원본 MusicXML을 직접 교정해 주세요.")
        (self.blockers if blocker else self.changes).append(message)


def _number(value: str | None) -> float:
    if value is None or len(value) > 32 or not DECIMAL.fullmatch(value.strip()):
        raise ValueError("음 길이 또는 divisions 표기를 확인해 주세요.")
    n = float(value)
    if not math.isfinite(n) or abs(n) > 1e9:
        raise ValueError("음 길이 또는 divisions가 지원 범위를 벗어났습니다.")
    return n


def _display(n: float) -> str:
    return f"{n:.10f}".rstrip("0").rstrip(".") or "0"


def _text(node: Element, name: str, fallback: str = "") -> str:
    return (node.findtext(f"{{*}}{name}") or fallback).strip()[:80]


def _review_note(
    note: Element, location: str, onset: float, duration: float, divisions: float, end: float, review: Review
) -> None:
    pitch = note.find("{*}pitch")
    if pitch is None or note.find("{*}cue") is not None:
        return
    alter = _text(pitch, "alter", "0")
    accidental = {"0": "", "1": "♯", "-1": "♭"}.get(alter, f"({alter})")
    name = _text(pitch, "step") + accidental + _text(pitch, "octave")
    where = f"{location} · 성부 {_text(note, 'voice', '1')} · 보표 {_text(note, 'staff', '1')} · {name}"
    release = _number(note.get("release", "0"))
    sounding = duration + release / divisions
    tied_start = any(tie.get("type") == "start" for tie in note.findall("{*}tie"))
    if max(duration, sounding) + onset <= end + EPSILON and release == 0:
        if tied_start and "release" in note.attrib:
            review.append(f"{where} · 시작 붙임줄의 release를 직접 확인해야 합니다.", blocker=True)
        return
    if onset >= end - EPSILON:
        review.append(
            f"{where} · 음이 마디 경계에서 또는 경계 뒤에서 시작해 직접 교정해야 합니다.", blocker=True
        )
        return
    if sounding <= 0 or _number(note.get("attack", "0")) or tied_start:
        review.append(f"{where} · 음의 시작·종료 또는 시작 붙임줄을 직접 확인해야 합니다.", blocker=True)
        return
    effective = min(sounding, end - onset)
    if sounding > effective + EPSILON:
        # MusicXML release is in the active divisions, relative to the written duration.
        value = _display((effective - duration) * divisions)
        if abs(float(value) / divisions + duration - effective) > EPSILON:
            raise ValueError(f"{where} · 음 종료 값을 정확히 표현할 수 없습니다.")
        note.set("release", value)
        action = "마디 끝에서 끊기"
    else:
        action = "기존 release 적용"
    review.append(
        f"{where} · 4분음표 단위 시작 {_display(onset)}, 길이 {_display(duration)} → {_display(effective)} ({action})"
    )


def _inspect(xml: bytes) -> tuple[Element, Review]:
    if len(xml) > MAX_XML or xml.count(b"<") > 400_000:
        raise ValueError("MusicXML 검토 크기 제한을 초과했습니다.")
    root = ElementTree.fromstring(xml)
    if root.tag.rsplit("}", 1)[-1] != "score-partwise":
        raise ValueError("파트별 MusicXML에서만 마디 종료를 검토할 수 있습니다.")
    parts = root.findall("{*}part")
    axis = written_measure_axis(root)
    if not axis.measures or axis.ambiguous or len(parts) > 64 or len(axis.measures) * len(parts) > 32_000:
        raise ValueError("파트의 마디 위치를 확정할 수 없어 원본을 직접 확인해야 합니다.")
    tempo = parse_musicxml_draft(xml, "omr.musicxml", MAX_XML)
    if axis.measures[0].find("{*}attributes/{*}time") is None or any(
        ("meter" in warning or "time signature" in warning or "implicit" in warning or "pickup" in warning)
        and "additive meter grouping flattened" not in warning
        and "short measure lacks implicit" not in warning
        and "metronome beat-unit" not in warning
        for warning in tempo["warnings"]
    ):
        raise ValueError("박자표 또는 못갖춘마디의 길이를 확정할 수 없어 직접 확인해야 합니다.")
    lengths = []
    for section in tempo["sections"]:
        meter = section["timeSignature"]
        lengths.extend(
            [meter["num"] * 4 / meter["denom"]] * (section["endMeasure"] - section["startMeasure"] + 1)
        )
    if pickup := tempo.get("anacrusis"):
        lengths[0] = pickup["beats"] * NOTE_VALUE_QUARTERS[tempo["sections"][0]["beatUnit"]]
    labels = {measure.get("number", "").strip(): i for i, measure in enumerate(axis.measures)}
    names = {
        part.get("id", ""): _text(part, "part-name") for part in root.findall("{*}part-list/{*}score-part")
    }
    review = Review()
    count = 0
    for part in parts:
        part_id = part.get("id", "")[:80]
        divisions = 0.0
        for index, measure in enumerate(part.findall("{*}measure")):
            label = measure.get("number", "").strip()
            bar = labels[label] if axis.missing else index
            location = f"{names.get(part_id) or part_id} ({part_id}) · {bar + 1}마디"
            if label and label != str(bar + 1):
                location += f" (악보 번호 {label[:80]})"
            cursor = 0.0
            chord: tuple[float, float] | None = None
            for event in measure:
                kind = event.tag.rsplit("}", 1)[-1]
                if kind == "attributes":
                    div = event.findtext("{*}divisions")
                    if div is not None:
                        divisions = _number(div)
                    if cursor > EPSILON and event.find("{*}time") is not None:
                        raise ValueError(f"{location} · 마디 중간 박자 변경은 직접 확인해야 합니다.")
                    # Conflicting staff/part meters cannot establish a single playback boundary.
                    for time in event.findall("{*}time"):
                        values = _text(time, "beats").split("+")
                        if not all(v.isdecimal() for v in values) or not _text(time, "beat-type").isdecimal():
                            raise ValueError(f"{location} · 박자표를 직접 확인해야 합니다.")
                        den = int(_text(time, "beat-type"))
                        if den == 0 or (
                            not (bar == 0 and pickup)
                            and abs(sum(map(int, values)) * 4 / den - lengths[bar]) > EPSILON
                        ):
                            raise ValueError(f"{location} · 파트별 박자표가 달라 직접 확인해야 합니다.")
                    continue
                if kind not in {"backup", "forward", "note"}:
                    continue
                if event.find("{*}grace") is not None:
                    chord = None
                    continue
                if divisions <= 0:
                    raise ValueError(f"{location} · divisions를 직접 확인해야 합니다.")
                duration = _number(event.findtext("{*}duration")) / divisions
                if duration <= 0 or duration > 1024:
                    raise ValueError(f"{location} · 음 길이를 직접 확인해야 합니다.")
                if kind != "note":
                    cursor += duration if kind == "forward" else -duration
                    chord = None
                else:
                    count += 1
                    if count > 100_000:
                        raise ValueError("검토할 수 있는 음표 수를 초과했습니다.")
                    if event.find("{*}chord") is None:
                        onset = cursor
                        chord = onset, duration
                        cursor += duration
                    elif chord is not None and duration <= chord[1] + EPSILON:
                        onset = chord[0]
                    else:
                        raise ValueError(f"{location} · 화음의 시작과 길이를 직접 확인해야 합니다.")
                    _review_note(event, location, onset, duration, divisions, lengths[bar], review)
                if cursor < -EPSILON or cursor > 1024:
                    raise ValueError(f"{location} · 성부 위치를 직접 확인해야 합니다.")
    return root, review


def review_candidate(job_id: str, compressed: bytes, *, trim: bool) -> AccompanimentOut:
    xml = gzip.decompress(compressed)
    try:
        root, review = _inspect(xml)
    except (ValueError, ElementTree.ParseError) as exc:
        if trim:
            raise ValueError(str(exc)) from exc
        return AccompanimentOut(job_id=job_id, music_xml=xml.decode("utf-8-sig"), review_messages=[str(exc)])
    if trim:
        if review.blockers:
            raise ValueError(" ".join(review.blockers))
        if not review.changes:
            raise ValueError("마디 끝에서 교정하거나 적용할 종료 지시가 없습니다.")
        xml = tostring(root, encoding="utf-8")
        if len(xml) > MAX_XML:
            raise ValueError("교정된 반주의 크기 제한을 초과했습니다.")
    return AccompanimentOut(
        job_id=job_id,
        music_xml=xml.decode("utf-8-sig"),
        trim_measure_overruns=trim,
        review_messages=[*review.changes, *review.blockers],
    )


def pack_review(source: AccompanimentOut) -> bytes:
    prefix = (
        FILE_PREFIX
        if source.source_kind == "file"
        else (REVIEW_PREFIX if source.trim_measure_overruns else CHECKED_PREFIX)
    )
    return gzip.compress(prefix + source.model_dump_json().encode(), mtime=0)


def published_source(job_id: str, compressed: bytes) -> AccompanimentOut:
    # The UTF-8 XML is at most 8 MiB. JSON quoting and the bounded review notes need extra room.
    envelope_limit = MAX_XML * 2 + 1024 * 1024
    with gzip.GzipFile(fileobj=io.BytesIO(compressed)) as stream:
        data = stream.read(envelope_limit + 1)
    if len(data) > envelope_limit:
        raise ValueError("저장된 반주 크기 제한을 초과했습니다.")
    if data.startswith(FILE_PREFIX):
        source = AccompanimentOut.model_validate_json(data[len(FILE_PREFIX) :])
        if (
            source.job_id != job_id
            or source.source_kind != "file"
            or not source.file_name
            or source.trim_measure_overruns
        ):
            raise ValueError("저장된 동반 파일의 정보가 일치하지 않습니다.")
        return source
    if data.startswith(CHECKED_PREFIX):
        source = AccompanimentOut.model_validate_json(data[len(CHECKED_PREFIX) :])
        if source.job_id != job_id or source.trim_measure_overruns or source.source_kind != "omr":
            raise ValueError("저장된 인식 원본의 검토 정보가 일치하지 않습니다.")
        return source
    if data.startswith(REVIEW_PREFIX):
        source = AccompanimentOut.model_validate_json(data[len(REVIEW_PREFIX) :])
        if source.job_id != job_id or not source.trim_measure_overruns:
            raise ValueError("저장된 인식 반주의 검토 정보가 일치하지 않습니다.")
        return source
    return AccompanimentOut(job_id=job_id, music_xml=data.decode("utf-8-sig"))
