from __future__ import annotations

import io
import math
import re
import zipfile
import zlib
from dataclasses import dataclass, replace
from typing import Any

from defusedxml import ElementTree as DefusedET
from defusedxml.common import DefusedXmlException

from .musicxml_alignment import missing_measure_warning, written_measure_axis

DEFAULT_QUARTER_BPM = 100.0
MAX_REPEAT_TIMES = 1_000

NOTE_VALUE_QUARTERS = {
    "whole": 4.0,
    "dottedWhole": 6.0,
    "half": 2.0,
    "dottedHalf": 3.0,
    "quarter": 1.0,
    "dottedQuarter": 1.5,
    "eighth": 0.5,
    "dottedEighth": 0.75,
    "sixteenth": 0.25,
    "dottedSixteenth": 0.375,
    "thirtySecond": 0.125,
}
SIMPLE_BEAT_UNITS = {
    1: "whole",
    2: "half",
    4: "quarter",
    8: "eighth",
    16: "sixteenth",
    32: "thirtySecond",
}
COMPOUND_BEAT_UNITS = {
    2: "dottedWhole",
    4: "dottedHalf",
    8: "dottedQuarter",
    16: "dottedEighth",
    32: "dottedSixteenth",
}
MUSICXML_BEAT_UNITS = {
    "whole": ("whole", 4.0),
    "half": ("half", 2.0),
    "quarter": ("quarter", 1.0),
    "eighth": ("eighth", 0.5),
    "16th": ("sixteenth", 0.25),
    "sixteenth": ("sixteenth", 0.25),
    "32nd": ("thirtySecond", 0.125),
    "thirty-second": ("thirtySecond", 0.125),
}
DOTTED_NOTE_VALUES = {
    "whole": "dottedWhole",
    "half": "dottedHalf",
    "quarter": "dottedQuarter",
    "eighth": "dottedEighth",
    "sixteenth": "dottedSixteenth",
}


@dataclass(frozen=True)
class MeasureState:
    beats: int = 4
    beat_type: int = 4
    quarter_bpm: float = DEFAULT_QUARTER_BPM
    beat_unit: str = "quarter"

    @property
    def bpm(self) -> float:
        return self.quarter_bpm / NOTE_VALUE_QUARTERS[self.beat_unit]


@dataclass(frozen=True)
class MeasureView:
    container: Any
    content: Any


@dataclass
class RepeatRecord:
    start_measure: int
    end_measure: int
    times: int
    endings: list[dict[str, Any]]


@dataclass(frozen=True)
class VoltaRecord:
    start_measure: int
    end_measure: int
    for_pass: tuple[int, ...]


@dataclass(frozen=True)
class Marker:
    name: str
    measure: int


@dataclass(frozen=True)
class NavigationCommand:
    kind: str
    at_measure: int
    target_name: str | None = None
    al_fine: bool = False
    al_coda: bool = False


@dataclass(frozen=True)
class TempoCandidate:
    quarter_bpm: float
    beat_unit: str | None
    source: str


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _elements(element: Any, name: str) -> list[Any]:
    return [child for child in element.iter() if _local(child.tag) == name]


def _direct(element: Any, name: str) -> list[Any]:
    return [child for child in list(element) if _local(child.tag) == name]


def _first_text(element: Any, name: str) -> str | None:
    for child in element.iter():
        if _local(child.tag) == name and child.text and str(child.text).strip():
            return str(child.text).strip()
    return None


def _warn(warnings: list[str], message: str) -> None:
    if message not in warnings:
        warnings.append(message)


def decode_musicxml(content: bytes | bytearray) -> str:
    message = "MusicXML을 UTF-8로 다시 내보내 주세요. 한글 제목과 파트명을 그대로 유지할 수 있습니다."
    try:
        text = content.decode("utf-8-sig")
    except UnicodeError as exc:
        raise ValueError(message) from exc
    encoding = re.match(r"""^\s*<\?xml\s+[^?]*\bencoding\s*=\s*['"]([^'"]+)['"]""", text, re.I)
    if "\0" in text or "\ufffd" in text or (encoding and encoding[1].lower() not in {"utf8", "utf-8"}):
        raise ValueError(message)
    return text


def _read_mxl_entry(archive: zipfile.ZipFile, entry: zipfile.ZipInfo, limit: int) -> bytes:
    if entry.file_size > limit or (entry.compress_size == 0 and entry.file_size > 0):
        raise ValueError("unsafe MXL entry")
    if entry.compress_size and entry.file_size / entry.compress_size > 100:
        raise ValueError(
            "MXL compression ratio is too high. 압축률이 100배를 넘습니다. 압축하지 않은 표준 MusicXML(.musicxml)로 다시 내보내 주세요."
        )
    return archive.read(entry)


def _extract_xml(
    content: bytes, filename: str, max_bytes: int, *, standard_compression_only: bool = False
) -> bytes:
    if len(content) > max_bytes:
        raise ValueError("MusicXML file exceeds upload limit")
    name = filename.casefold()
    if not (name.endswith(".mxl") or (name.endswith(".musicmxl") and content.startswith(b"PK\x03\x04"))):
        return content

    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            names = archive.namelist()
            if len(names) > 2048 or len(names) != len(set(names)):
                raise ValueError("too many or duplicate MXL entries")
            if standard_compression_only and any(
                info.compress_type not in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED}
                for info in archive.infolist()
            ):
                raise ValueError("unsupported MXL compression")
            if "META-INF/container.xml" in names:
                manifest = _read_mxl_entry(archive, archive.getinfo("META-INF/container.xml"), 64 * 1024)
                try:
                    root = DefusedET.fromstring(decode_musicxml(manifest))
                except (DefusedET.ParseError, DefusedXmlException, LookupError) as exc:
                    raise ValueError("invalid MXL container") from exc
                rootfiles = _elements(root, "rootfile")
                target = rootfiles[0].get("full-path") if rootfiles else None
            else:
                target = next(
                    (
                        path
                        for path in names
                        if not path.casefold().startswith("meta-inf/")
                        and path.casefold().endswith((".xml", ".musicxml"))
                    ),
                    None,
                )
            if not target or target.casefold().startswith("meta-inf/") or target not in names:
                raise ValueError("MXL archive does not contain its score")
            return _read_mxl_entry(archive, archive.getinfo(target), max_bytes)
    except (zipfile.BadZipFile, RuntimeError, zlib.error) as exc:
        raise ValueError("invalid MXL archive") from exc


def _measure_views(root: Any, warnings: list[str]) -> list[MeasureView]:
    if _local(root.tag) == "score-partwise":
        parts = _direct(root, "part")
        if not parts:
            raise ValueError("MusicXML document has no part")
        axis = written_measure_axis(root)
        warnings.extend(axis.label_warnings)
        if axis.ambiguous:
            _warn(warnings, "parts contain different measure counts; the first part was used")
        elif axis.missing:
            _warn(warnings, "parts contain missing measures; aligned by their written measure numbers")
        views = [MeasureView(measure, measure) for measure in axis.measures]
        _check_part_directions(root, views, warnings, aligned=bool(axis.missing))
        return views

    measures = _direct(root, "measure")
    if not measures:
        return []
    first_parts = _direct(measures[0], "part")
    if not first_parts:
        raise ValueError(
            "1마디에 파트 정보가 없습니다. 쉬는 마디에도 파트를 포함해 MusicXML을 다시 내보내 주세요."
        )
    part_id = str(first_parts[0].attrib.get("id", ""))
    result: list[MeasureView] = []
    positions: dict[str, set[int]] = {}
    for entry in root.findall("{*}part-list/{*}score-part"):
        if len(positions) >= 64:
            break
        if identity := entry.get("id", "").strip():
            positions[identity] = set()
    for number, measure in enumerate(measures, start=1):
        parts = _direct(measure, "part")
        selected = next(
            (part for part in parts if str(part.attrib.get("id", "")) == part_id),
            parts[0] if parts else None,
        )
        if selected is None:
            raise ValueError(
                f"{number}마디에 파트 정보가 없습니다. 쉬는 마디에도 파트를 포함해 MusicXML을 다시 내보내 주세요."
            )
        for part in parts:
            identity = part.get("id", "").strip()
            if identity and (identity in positions or len(positions) < 64):
                positions.setdefault(identity, set()).add(number)
        result.append(MeasureView(measure, selected))
    for identity, present in positions.items():
        if len(present) < len(measures):
            _warn(warnings, missing_measure_warning(identity, present, len(measures)))
    _check_part_directions(root, result, warnings)
    return result


def _global_directions(measure: Any) -> set[tuple[str, ...]]:
    values: set[tuple[str, ...]] = set()
    for item in measure.iter():
        kind = _local(item.tag)
        if kind == "sound":
            for key in ("tempo", "dacapo", "dalsegno", "segno", "tocoda", "coda", "fine"):
                if key in item.attrib:
                    values.add((key, item.attrib[key].strip()))
        elif kind in {"repeat", "ending"}:
            values.add(
                (
                    kind,
                    item.get("type", ""),
                    item.get("direction", ""),
                    item.get("number", ""),
                    item.get("times", "2"),
                )
            )
        elif kind in {"segno", "coda"}:
            values.add((kind, item.get("id", "")))
        elif kind == "metronome":
            values.add(
                (
                    kind,
                    _first_text(item, "beat-unit") or "",
                    _first_text(item, "per-minute") or "",
                    str(len(_elements(item, "beat-unit-dot"))),
                )
            )
        elif kind == "words":
            text = re.sub(r"[^a-z]", "", (item.text or "").casefold())
            if re.match(r"^(rit|rall|accel|dc|ds|dacapo|dalsegno|fine|segno|coda|tocoda)", text):
                values.add((text,))
    return values


def _check_part_directions(
    root: Any, measures: list[MeasureView], warnings: list[str], *, aligned: bool = False
) -> None:
    applied: dict[int, set[tuple[str, ...]]] = {}
    examples = 0

    def compare(index: int, item: Any, part: Any) -> None:
        nonlocal examples
        if index >= len(measures) or examples > 20:
            return
        primary = measures[index].content
        if primary is item:
            return
        other = _global_directions(item)
        if not other:
            return
        if index not in applied:
            applied[index] = _global_directions(primary)
        if other <= applied[index]:
            return
        examples += 1
        if examples > 20:
            _warn(warnings, "그 밖에도 파트별 지시가 다릅니다. 첫 파트를 기준으로 적용했습니다.")
            return
        name = (part.get("id") or "?")[:64]
        _warn(
            warnings,
            f"{index + 1}마디의 {name} 파트에 다른 템포·반복·이동 지시가 있습니다. 첫 파트 기준을 유지했습니다. 해당 마디를 편집기에서 확인하세요.",
        )

    if _local(root.tag) == "score-partwise":
        # Only a proven unique alignment may move a sparse part's comparison index.
        by_label = (
            {view.content.get("number", "").strip(): i for i, view in enumerate(measures)} if aligned else {}
        )
        for part in _direct(root, "part"):
            bars = _direct(part, "measure")
            if by_label:
                for bar in bars:
                    compare(by_label[bar.get("number", "").strip()], bar, part)
            elif len(bars) == len(measures):
                for index, bar in enumerate(bars):
                    compare(index, bar, part)
    else:
        for index, bar in enumerate(_direct(root, "measure")):
            for part in _direct(bar, "part"):
                compare(index, part, part)


def _parse_meter(
    measure: MeasureView,
    number: int,
    current: MeasureState,
    warnings: list[str],
) -> MeasureState:
    time_elements = _elements(measure.content, "time")
    if not time_elements:
        return current
    if len(time_elements) > 1:
        _warn(warnings, f"measure {number}: multiple staff meters are unsupported; first used")
    time_element = time_elements[0]
    beats_values = [str(item.text or "").strip() for item in _direct(time_element, "beats")]
    beat_types = [str(item.text or "").strip() for item in _direct(time_element, "beat-type")]
    if len(beats_values) != 1 or len(beat_types) != 1:
        _warn(warnings, f"measure {number}: alternating or missing meter ignored")
        return current
    try:
        additive = [int(token.strip()) for token in beats_values[0].split("+")]
        beats = sum(additive)
        beat_type = int(beat_types[0])
    except ValueError:
        _warn(warnings, f"measure {number}: invalid time signature ignored")
        return current
    if any(value <= 0 for value in additive) or beats <= 0 or beat_type <= 0:
        _warn(warnings, f"measure {number}: invalid time signature ignored")
        return current
    if beat_type & (beat_type - 1):
        _warn(warnings, f"measure {number}: non-power-of-two meter ignored")
        return current
    beat_unit = _default_beat_unit(beats, beat_type)
    if beat_unit is None:
        _warn(warnings, f"measure {number}: meter denominator {beat_type} is unsupported")
        return current
    if len(additive) > 1:
        _warn(
            warnings,
            f"measure {number}: additive meter grouping flattened to {beats}/{beat_type}",
        )
    return MeasureState(beats, beat_type, current.quarter_bpm, beat_unit)


def _default_beat_unit(beats: int, beat_type: int) -> str | None:
    if beats >= 6 and beats % 3 == 0:
        return COMPOUND_BEAT_UNITS.get(beat_type)
    return SIMPLE_BEAT_UNITS.get(beat_type)


def _beat_count(state: MeasureState, beat_unit: str | None = None) -> float:
    unit = beat_unit or state.beat_unit
    return state.beats * (4 / state.beat_type) / NOTE_VALUE_QUARTERS[unit]


def _compatible_beat_unit(state: MeasureState, beat_unit: str) -> bool:
    count = _beat_count(state, beat_unit)
    return math.isfinite(count) and count > 0 and math.isclose(count, round(count), abs_tol=1e-9)


def _metronome_candidate(
    metronome: Any,
    number: int,
    warnings: list[str],
) -> TempoCandidate | None:
    per_minute = _first_text(metronome, "per-minute")
    unit_text = _first_text(metronome, "beat-unit")
    if per_minute is None or unit_text is None:
        _warn(warnings, f"measure {number}: incomplete metronome marking ignored")
        return None
    try:
        per_minute_value = float(per_minute)
    except ValueError:
        _warn(warnings, f"measure {number}: invalid metronome tempo ignored")
        return None
    if not math.isfinite(per_minute_value) or per_minute_value <= 0:
        _warn(warnings, f"measure {number}: invalid metronome tempo ignored")
        return None
    parsed = MUSICXML_BEAT_UNITS.get(unit_text.casefold())
    if parsed is None:
        _warn(warnings, f"measure {number}: metronome beat-unit {unit_text!r} is unsupported")
        return None
    parsed_beat_unit, quarter_length = parsed
    beat_unit: str | None = parsed_beat_unit
    dot_count = len(_elements(metronome, "beat-unit-dot"))
    if dot_count:
        quarter_length *= 2 - 1 / (2**dot_count)
        if dot_count == 1 and beat_unit in DOTTED_NOTE_VALUES:
            beat_unit = DOTTED_NOTE_VALUES[beat_unit]
        else:
            _warn(
                warnings,
                f"measure {number}: multiply-dotted metronome unit converted to quarter tempo",
            )
            beat_unit = None
    return TempoCandidate(per_minute_value * quarter_length, beat_unit, "metronome")


def _sound_tempo_candidate(sound: Any, number: int, warnings: list[str]) -> TempoCandidate | None:
    raw = sound.attrib.get("tempo")
    if raw is None:
        return None
    try:
        value = float(raw)
    except ValueError:
        _warn(warnings, f"measure {number}: invalid sound tempo ignored")
        return None
    if not math.isfinite(value) or value <= 0:
        _warn(warnings, f"measure {number}: invalid sound tempo ignored")
        return None
    return TempoCandidate(value, None, "sound")


def _parse_tempo(
    measure: MeasureView,
    number: int,
    current: MeasureState,
    warnings: list[str],
) -> tuple[MeasureState, bool]:
    candidates: list[TempoCandidate] = []
    seen_sounds: set[int] = set()
    directions = _direct(measure.content, "direction")
    for direction in directions:
        offset = _first_text(direction, "offset")
        if offset is not None:
            try:
                if not math.isclose(float(offset), 0, abs_tol=1e-9):
                    _warn(
                        warnings,
                        f"measure {number}: mid-measure tempo/navigation offset applied at boundary",
                    )
            except ValueError:
                _warn(warnings, f"measure {number}: invalid direction offset ignored")
        sound_candidates: list[TempoCandidate] = []
        for sound in _elements(direction, "sound"):
            seen_sounds.add(id(sound))
            candidate = _sound_tempo_candidate(sound, number, warnings)
            if candidate is not None:
                sound_candidates.append(candidate)
        metronome_candidates = [
            candidate
            for metronome in _elements(direction, "metronome")
            for candidate in [_metronome_candidate(metronome, number, warnings)]
            if candidate is not None
        ]
        if len(sound_candidates) > 1 or len(metronome_candidates) > 1:
            _warn(warnings, f"measure {number}: multiple tempo marks reduced to one boundary tempo")
        sound_candidate = sound_candidates[0] if sound_candidates else None
        metronome_candidate = metronome_candidates[0] if metronome_candidates else None
        if sound_candidate is not None and metronome_candidate is not None:
            if not math.isclose(
                sound_candidate.quarter_bpm,
                metronome_candidate.quarter_bpm,
                rel_tol=0.005,
                abs_tol=0.1,
            ):
                _warn(
                    warnings,
                    f"measure {number}: sound and metronome tempos disagree; sound tempo used",
                )
            candidates.append(
                TempoCandidate(
                    sound_candidate.quarter_bpm,
                    metronome_candidate.beat_unit,
                    "sound+metronome",
                )
            )
        elif sound_candidate is not None:
            candidates.append(sound_candidate)
        elif metronome_candidate is not None:
            candidates.append(metronome_candidate)

    for sound in _elements(measure.content, "sound"):
        if id(sound) in seen_sounds:
            continue
        candidate = _sound_tempo_candidate(sound, number, warnings)
        if candidate is not None:
            candidates.append(candidate)
    unique_tempos = {(round(candidate.quarter_bpm, 9), candidate.beat_unit) for candidate in candidates}
    if len(unique_tempos) > 1:
        _warn(warnings, f"measure {number}: multiple tempo changes cannot be represented; first used")
    if not candidates:
        words = " ".join(
            str(word.text or "") for direction in directions for word in _elements(direction, "words")
        ).casefold()
        if "rit" in words or "rall" in words or "accel" in words:
            _warn(warnings, f"measure {number}: textual tempo ramp requires an explicit target tempo")
        return current, False
    selected = candidates[0]
    beat_unit = current.beat_unit
    if selected.beat_unit is not None:
        if _compatible_beat_unit(current, selected.beat_unit):
            beat_unit = selected.beat_unit
        else:
            _warn(
                warnings,
                f"measure {number}: metronome beat-unit does not divide the meter; meter beat used",
            )
    resolved_bpm = selected.quarter_bpm / NOTE_VALUE_QUARTERS[beat_unit]
    if not math.isfinite(resolved_bpm):
        _warn(warnings, f"measure {number}: tempo exceeds the supported numeric range; ignored")
        return current, False
    return replace(current, quarter_bpm=selected.quarter_bpm, beat_unit=beat_unit), True


def _parse_divisions(
    measure: MeasureView,
    number: int,
    current: int | None,
    warnings: list[str],
) -> int | None:
    raw = _first_text(measure.content, "divisions")
    if raw is None:
        return current
    try:
        value = int(raw)
    except ValueError:
        _warn(warnings, f"measure {number}: invalid divisions ignored")
        return current
    if value <= 0:
        _warn(warnings, f"measure {number}: invalid divisions ignored")
        return current
    return value


def _measure_duration_quarters(
    measure: MeasureView,
    divisions: int | None,
    number: int,
    warnings: list[str],
) -> float | None:
    if divisions is None:
        if _elements(measure.content, "duration"):
            _warn(warnings, f"measure {number}: duration has no divisions; pickup not inferred")
        return None
    cursor = 0.0
    last_onset = 0.0
    maximum = 0.0
    saw_duration = False
    for element in list(measure.content):
        name = _local(element.tag)
        if name not in {"note", "backup", "forward"}:
            continue
        raw = _first_text(element, "duration")
        if raw is None:
            continue
        try:
            duration = float(raw) / divisions
        except ValueError:
            _warn(warnings, f"measure {number}: invalid note duration ignored")
            continue
        if not math.isfinite(duration) or duration < 0:
            _warn(warnings, f"measure {number}: invalid note duration ignored")
            continue
        saw_duration = True
        if name == "backup":
            cursor = max(0.0, cursor - duration)
        elif name == "forward":
            cursor += duration
            maximum = max(maximum, cursor)
        elif _elements(element, "chord"):
            maximum = max(maximum, last_onset + duration)
        else:
            last_onset = cursor
            cursor += duration
            maximum = max(maximum, cursor)
    return maximum if saw_duration else None


def _pickup_for_first_measure(
    measure: MeasureView,
    state: MeasureState,
    divisions: int | None,
    warnings: list[str],
) -> dict[str, int] | None:
    implicit = str(measure.container.attrib.get("implicit", "no")).casefold() == "yes"
    duration = _measure_duration_quarters(measure, divisions, 1, warnings)
    nominal = state.beats * (4 / state.beat_type)
    if not implicit:
        if duration is not None and duration + 1e-9 < nominal:
            _warn(warnings, "measure 1: short measure lacks implicit='yes'; pickup not inferred")
        return None
    if duration is None or duration <= 0:
        _warn(warnings, "measure 1: implicit pickup duration could not be determined")
        return None
    if duration + 1e-9 >= nominal:
        _warn(warnings, "measure 1: implicit measure is not shorter than its meter; pickup omitted")
        return None
    beats = duration / NOTE_VALUE_QUARTERS[state.beat_unit]
    rounded = round(beats)
    if rounded < 1 or not math.isclose(beats, rounded, abs_tol=1e-9):
        _warn(
            warnings,
            "measure 1: pickup is fractional in the selected beat-unit and cannot be represented",
        )
        return None
    if rounded >= round(_beat_count(state)):
        _warn(warnings, "measure 1: pickup must be shorter than a complete measure")
        return None
    return {"beats": rounded}


def _repeat_times(element: Any, number: int, warnings: list[str]) -> int | None:
    raw = element.attrib.get("times")
    if raw is None:
        return 2
    try:
        parsed = float(raw)
    except ValueError:
        _warn(warnings, f"measure {number}: invalid repeat times; repeat ignored")
        return None
    if not math.isfinite(parsed) or not parsed.is_integer():
        _warn(warnings, f"measure {number}: non-integral repeat times; repeat ignored")
        return None
    value = int(parsed)
    if value < 2:
        _warn(warnings, f"measure {number}: repeat times below 2 has no supported repeat effect")
        return None
    if value > MAX_REPEAT_TIMES:
        _warn(warnings, f"measure {number}: repeat times exceeds safe expansion limit; ignored")
        return None
    return value


def _ending_numbers(raw: str, number: int, warnings: list[str]) -> tuple[int, ...] | None:
    result: dict[int, None] = {}
    for token in raw.split(","):
        match = re.fullmatch(r"(\d+)(?:\s*-\s*(\d+))?", token.strip().rstrip("."))
        if match is None:
            _warn(warnings, f"measure {number}: invalid volta ending number {raw!r}")
            return None
        first, last = match.group(1), match.group(2) or match.group(1)
        # Enforce the repeat contract before converting or expanding a written range.
        bounds = [digits.lstrip("0") or "0" for digits in (first, last)]
        if any(len(digits) > len(str(MAX_REPEAT_TIMES)) for digits in bounds):
            _warn(warnings, f"measure {number}: volta ending exceeds supported repeat count")
            return None
        start, end = map(int, bounds)
        if start < 1 or end < start or end > MAX_REPEAT_TIMES:
            _warn(warnings, f"measure {number}: invalid or unsupported volta ending range")
            return None
        result.update(dict.fromkeys(range(start, end + 1)))
    return tuple(result)


def _collect_repeats_and_voltas(
    measures: list[MeasureView], warnings: list[str]
) -> tuple[list[dict[str, Any]], list[VoltaRecord]]:
    repeat_stack: list[int] = []
    repeats: list[RepeatRecord] = []
    voltas: list[VoltaRecord] = []
    open_volta: tuple[int, tuple[int, ...]] | None = None
    for number, measure in enumerate(measures, start=1):
        for ending in _elements(measure.content, "ending"):
            ending_type = str(ending.attrib.get("type", ""))
            if ending_type == "start":
                passes = _ending_numbers(str(ending.attrib.get("number", "")), number, warnings)
                if passes is None:
                    continue
                if open_volta is not None:
                    _warn(warnings, f"measure {number}: nested or unclosed volta ending ignored")
                open_volta = (number, passes)
            elif ending_type in {"stop", "discontinue"}:
                if open_volta is None:
                    _warn(warnings, f"measure {number}: volta ending stop has no start")
                    continue
                start, passes = open_volta
                voltas.append(VoltaRecord(start, number, passes))
                open_volta = None
            else:
                _warn(warnings, f"measure {number}: unsupported volta ending type {ending_type!r}")

        for repeat in _elements(measure.content, "repeat"):
            direction = repeat.attrib.get("direction")
            if direction == "forward":
                repeat_stack.append(number)
                continue
            if direction != "backward":
                _warn(warnings, f"measure {number}: invalid repeat direction ignored")
                continue
            times = _repeat_times(repeat, number, warnings)
            start = repeat_stack.pop() if repeat_stack else 1
            if "after-jump" in repeat.attrib:
                _warn(
                    warnings,
                    f"measure {number}: conditional after-jump repeat approximated as unconditional",
                )
            if times is not None:
                repeats.append(RepeatRecord(start, number, times, []))
    if open_volta is not None:
        _warn(warnings, "unclosed volta ending ignored")
    for start in repeat_stack:
        _warn(warnings, f"measure {start}: forward repeat has no backward repeat and was ignored")
    return _attach_voltas(repeats, voltas, warnings), voltas


def _attach_voltas(
    repeats: list[RepeatRecord],
    voltas: list[VoltaRecord],
    warnings: list[str],
) -> list[dict[str, Any]]:
    for volta in voltas:
        candidates = [
            repeat
            for repeat in repeats
            if repeat.start_measure <= volta.start_measure <= repeat.end_measure + 1
            and (volta.start_measure <= repeat.end_measure or bool(repeat.endings))
        ]
        candidates.sort(key=lambda repeat: (repeat.start_measure, -repeat.end_measure), reverse=True)
        if not candidates:
            _warn(
                warnings,
                f"measures {volta.start_measure}-{volta.end_measure}: volta is outside a repeat; ignored",
            )
            continue
        repeat = candidates[0]
        valid_passes = tuple(pass_number for pass_number in volta.for_pass if pass_number <= repeat.times)
        if valid_passes != volta.for_pass:
            _warn(
                warnings,
                f"measures {volta.start_measure}-{volta.end_measure}: volta references unavailable passes",
            )
        if not valid_passes:
            continue
        if any(
            volta.start_measure <= ending["measures"][1] and ending["measures"][0] <= volta.end_measure
            for ending in repeat.endings
        ):
            _warn(
                warnings,
                f"measures {volta.start_measure}-{volta.end_measure}: overlapping volta ignored",
            )
            continue
        repeat.end_measure = max(repeat.end_measure, volta.end_measure)
        repeat.endings.append(
            {
                "measures": [volta.start_measure, volta.end_measure],
                "forPass": list(valid_passes),
            }
        )

    accepted: list[RepeatRecord] = []
    for repeat in repeats:
        conflict = next(
            (other for other in accepted if _repeat_ranges_conflict(repeat, other)),
            None,
        )
        if conflict is not None:
            _warn(
                warnings,
                f"measures {repeat.start_measure}-{repeat.end_measure}: ambiguous repeat range ignored",
            )
            continue
        accepted.append(repeat)
    return [
        {
            "type": "repeat",
            "startMeasure": repeat.start_measure,
            "endMeasure": repeat.end_measure,
            "times": repeat.times,
            **({"endings": repeat.endings} if repeat.endings else {}),
        }
        for repeat in accepted
    ]


def _repeat_ranges_conflict(left: RepeatRecord, right: RepeatRecord) -> bool:
    identical = left.start_measure == right.start_measure and left.end_measure == right.end_measure
    crosses = (
        left.start_measure < right.start_measure <= left.end_measure < right.end_measure
        or right.start_measure < left.start_measure <= right.end_measure < left.end_measure
    )
    return identical or crosses


def _canonical_words(direction: Any) -> str:
    words = " ".join(str(item.text or "") for item in _elements(direction, "words"))
    return re.sub(r"[^a-z]", "", words.casefold())


def _marker_name(value: str | None) -> str:
    cleaned = (value or "").strip()
    return "default" if not cleaned or cleaned.casefold() == "yes" else cleaned


def _add_marker(markers: list[Marker], marker: Marker) -> None:
    if marker not in markers:
        markers.append(marker)


def _add_command(commands: list[NavigationCommand], command: NavigationCommand) -> None:
    if command not in commands:
        commands.append(command)


def _collect_navigation(
    measures: list[MeasureView], warnings: list[str]
) -> tuple[list[NavigationCommand], list[Marker], list[int], list[Marker], list[Marker]]:
    commands: list[NavigationCommand] = []
    segnos: list[Marker] = []
    fines: list[int] = []
    to_codas: list[Marker] = []
    codas: list[Marker] = []
    for number, measure in enumerate(measures, start=1):
        for direction in measure.content:
            element_name = _local(direction.tag)
            if element_name not in {"direction", "sound", "barline"}:
                continue
            sounds = [direction] if element_name == "barline" else _elements(direction, "sound")
            canonical = _canonical_words(direction)
            al_fine = "alfine" in canonical
            al_coda = "alcoda" in canonical
            semantic_command_seen = False
            semantic_marker_seen = False
            conditional_marker = False
            sound_segno_names = [
                _marker_name(str(sound.attrib["segno"])) for sound in sounds if "segno" in sound.attrib
            ]
            sound_coda_names = [
                _marker_name(str(sound.attrib["coda"])) for sound in sounds if "coda" in sound.attrib
            ]
            for sound in sounds:
                has_dc = str(sound.attrib.get("dacapo", "no")).casefold() == "yes"
                has_ds = "dalsegno" in sound.attrib
                has_marker = bool(sound.attrib.keys() & {"segno", "fine", "coda", "tocoda"})
                if sound.attrib.get("time-only") is not None and (has_dc or has_ds or has_marker):
                    semantic_command_seen |= has_dc or has_ds
                    semantic_marker_seen |= has_marker
                    conditional_marker |= has_marker
                    _warn(
                        warnings,
                        f"measure {number}: pass-conditional navigation is unsupported and ignored",
                    )
                    continue
                if "segno" in sound.attrib:
                    semantic_marker_seen = True
                    _add_marker(segnos, Marker(_marker_name(str(sound.attrib["segno"])), number))
                if "fine" in sound.attrib:
                    semantic_marker_seen = True
                    if number not in fines:
                        fines.append(number)
                if "tocoda" in sound.attrib:
                    semantic_marker_seen = True
                    _add_marker(
                        to_codas,
                        Marker(_marker_name(str(sound.attrib["tocoda"])), number),
                    )
                if "coda" in sound.attrib:
                    semantic_marker_seen = True
                    _add_marker(codas, Marker(_marker_name(str(sound.attrib["coda"])), number))

                if not has_dc and not has_ds:
                    if str(sound.attrib.get("forward-repeat", "no")).casefold() == "yes":
                        _warn(
                            warnings,
                            f"measure {number}: sound forward-repeat is unsupported and ignored",
                        )
                    continue
                semantic_command_seen = True
                if has_dc and has_ds:
                    _warn(warnings, f"measure {number}: simultaneous D.C. and D.S. ignored")
                    continue
                if has_dc:
                    _add_command(commands, NavigationCommand("dc", number, None, al_fine, al_coda))
                else:
                    _add_command(
                        commands,
                        NavigationCommand(
                            "ds",
                            number,
                            _marker_name(str(sound.attrib.get("dalsegno", ""))),
                            al_fine,
                            al_coda,
                        ),
                    )

            for element in _elements(direction, "segno"):
                if conditional_marker:
                    continue
                semantic_marker_seen = True
                name = _marker_name(
                    str(element.attrib.get("id", ""))
                    or (sound_segno_names[0] if len(sound_segno_names) == 1 else "")
                )
                _add_marker(segnos, Marker(name, number))
            for element in _elements(direction, "coda"):
                if conditional_marker:
                    continue
                semantic_marker_seen = True
                name = _marker_name(
                    str(element.attrib.get("id", ""))
                    or (sound_coda_names[0] if len(sound_coda_names) == 1 else "")
                )
                _add_marker(codas, Marker(name, number))

            if not semantic_command_seen:
                is_dc = re.fullmatch(r"(dc|dacapo)(alfine|alcoda)?", canonical)
                is_ds = re.fullmatch(r"(ds|dalsegno)(alfine|alcoda)?", canonical)
                if is_dc:
                    _add_command(commands, NavigationCommand("dc", number, None, al_fine, al_coda))
                elif is_ds:
                    _add_command(
                        commands, NavigationCommand("ds", number, _marker_name(None), al_fine, al_coda)
                    )
                elif not semantic_marker_seen and canonical == "fine" and number not in fines:
                    fines.append(number)
                elif not semantic_marker_seen and canonical in {"tocoda", "alcoda"}:
                    _add_marker(to_codas, Marker("default", number))
                elif not semantic_marker_seen and canonical == "coda":
                    _add_marker(codas, Marker("default", number))
                elif not semantic_marker_seen and canonical == "segno":
                    _add_marker(segnos, Marker("default", number))
                elif not semantic_marker_seen and re.search(r"dacapo|dalsegno|tocoda|^(dc|ds)", canonical):
                    _warn(warnings, f"measure {number}: unsupported navigation words ignored")
    return commands, segnos, fines, to_codas, codas


def _resolve_marker_measure(
    markers: list[Marker],
    target_name: str | None,
    label: str,
    at_measure: int,
    warnings: list[str],
) -> int | None:
    if target_name and target_name != "default":
        candidates = {marker.measure for marker in markers if marker.name == target_name}
    else:
        candidates = {marker.measure for marker in markers}
    if len(candidates) != 1:
        _warn(
            warnings,
            f"measure {at_measure}: {label} target is missing or ambiguous; navigation ignored",
        )
        return None
    return next(iter(candidates))


def _resolve_coda_pair(
    to_codas: list[Marker], codas: list[Marker], warnings: list[str]
) -> tuple[int, int] | None:
    if len({(marker.name, marker.measure) for marker in to_codas}) != 1:
        _warn(warnings, "To Coda target is missing or ambiguous")
        return None
    trigger = to_codas[0]
    if trigger.name != "default":
        target_measures = {marker.measure for marker in codas if marker.name == trigger.name}
    else:
        target_measures = {marker.measure for marker in codas}
    if len(target_measures) != 1:
        _warn(warnings, "Coda target is missing or ambiguous")
        return None
    target = next(iter(target_measures))
    if target == trigger.measure:
        _warn(warnings, "To Coda and Coda resolve to the same measure; coda ignored")
        return None
    return trigger.measure, target


def _navigation_jumps(measures: list[MeasureView], warnings: list[str]) -> list[dict[str, Any]]:
    commands, segnos, fines, to_codas, codas = _collect_navigation(measures, warnings)
    coda_pair = _resolve_coda_pair(to_codas, codas, warnings) if to_codas or codas else None
    jumps: list[dict[str, Any]] = []
    emitted_fine = False
    emitted_coda = False
    kinds: dict[int, set[str]] = {}
    choices: dict[int, list[str]] = {}
    for command in commands:
        kinds.setdefault(command.at_measure, set()).add(command.kind)
        choice = "D.C." if command.kind == "dc" else "D.S. " + (command.target_name or "Segno")[:64]
        choices.setdefault(command.at_measure, []).append(
            choice + (" al Fine" if command.al_fine else "") + (" al Coda" if command.al_coda else "")
        )
    for command in commands:
        if len(kinds[command.at_measure]) > 1:
            _warn(warnings, f"measure {command.at_measure}: simultaneous D.C. and D.S. ignored")
            continue
        alternatives = choices[command.at_measure]
        if len(alternatives) > 1:
            labels = " / ".join(sorted(alternatives[:4]))
            _warn(
                warnings,
                f"{command.at_measure}마디의 목적지 또는 종료 조건이 다릅니다. {labels} 중 하나를 편집기에서 선택하세요. 이동은 보류합니다.",
            )
            continue
        wants_fine = command.al_fine
        wants_coda = command.al_coda
        if not wants_fine and not wants_coda and len(commands) == 1:
            if fines and coda_pair is not None:
                _warn(
                    warnings,
                    f"measure {command.at_measure}: both Fine and Coda targets are ambiguous; navigation ignored",
                )
                continue
            wants_fine = bool(fines)
            wants_coda = coda_pair is not None
        if wants_fine and wants_coda:
            _warn(
                warnings,
                f"measure {command.at_measure}: simultaneous al Fine and al Coda ignored",
            )
            continue
        jump: dict[str, Any] = {"type": command.kind, "atMeasure": command.at_measure}
        if command.kind == "ds":
            segno_measure = _resolve_marker_measure(
                segnos, command.target_name, "Segno", command.at_measure, warnings
            )
            if segno_measure is None:
                continue
            jump["segnoMeasure"] = segno_measure
        if wants_fine:
            fine_measures = set(fines)
            if len(fine_measures) != 1:
                _warn(
                    warnings,
                    f"measure {command.at_measure}: Fine target is missing or ambiguous; navigation ignored",
                )
                continue
            jump["alFine"] = next(iter(fine_measures))
            emitted_fine = True
        if wants_coda:
            if coda_pair is None:
                _warn(
                    warnings,
                    f"measure {command.at_measure}: Coda route is incomplete; navigation ignored",
                )
                continue
            jump["alCoda"] = True
            emitted_coda = True
        jumps.append(jump)
    if emitted_coda and coda_pair is not None:
        jumps.append({"type": "coda", "toCodaMeasure": coda_pair[0], "codaMeasure": coda_pair[1]})
    if fines and not emitted_fine:
        _warn(warnings, "Fine marker is not attached to a valid D.C./D.S. route and was ignored")
    if (to_codas or codas) and not emitted_coda:
        _warn(warnings, "Coda markers are not attached to a valid D.C./D.S. route and were ignored")
    if segnos and not any(jump["type"] == "ds" for jump in jumps):
        _warn(warnings, "Segno marker is not attached to a valid D.S. route and was ignored")
    return jumps


def _sections(states: list[MeasureState]) -> list[dict[str, Any]]:
    sections: list[dict[str, Any]] = []
    section_start = 1
    for index, state in enumerate(states, start=1):
        next_state = states[index] if index < len(states) else None
        if next_state != state:
            rounded_bpm = round(state.bpm, 3)
            sections.append(
                {
                    "id": f"section-{len(sections) + 1}",
                    "startMeasure": section_start,
                    "endMeasure": index,
                    "timeSignature": {"num": state.beats, "denom": state.beat_type},
                    "bpm": rounded_bpm if rounded_bpm > 0 else state.bpm,
                    "beatUnit": state.beat_unit,
                }
            )
            section_start = index + 1
    return sections


def parse_musicxml_draft(content: bytes, filename: str, max_bytes: int) -> dict[str, Any]:
    xml = decode_musicxml(_extract_xml(content, filename, max_bytes))
    try:
        root = DefusedET.fromstring(xml)
    except Exception as exc:
        raise ValueError("invalid MusicXML document") from exc
    if _local(root.tag) not in {"score-partwise", "score-timewise"}:
        raise ValueError("unsupported MusicXML root")

    title = _first_text(root, "work-title") or _first_text(root, "movement-title")
    warnings: list[str] = []
    measures = _measure_views(root, warnings)
    if not measures:
        raise ValueError("MusicXML document has no measures")

    current = MeasureState()
    states: list[MeasureState] = []
    divisions: int | None = None
    anacrusis: dict[str, int] | None = None
    saw_tempo = False
    for number, measure in enumerate(measures, start=1):
        before_marks = len(warnings)
        current = _parse_meter(measure, number, current, warnings)
        current, found_tempo = _parse_tempo(measure, number, current, warnings)
        if len(warnings) > before_marks:
            _warn(
                warnings,
                f"{number}마디의 적용 속도는 4분음표 기준 {round(current.quarter_bpm, 3):g} BPM입니다.",
            )
        saw_tempo = saw_tempo or found_tempo
        divisions = _parse_divisions(measure, number, divisions, warnings)
        if number == 1:
            anacrusis = _pickup_for_first_measure(measure, current, divisions, warnings)
        elif str(measure.container.attrib.get("implicit", "no")).casefold() == "yes":
            _warn(
                warnings,
                f"measure {number}: non-initial implicit measure cannot be represented as anacrusis",
            )
        states.append(current)

    if not saw_tempo:
        _warn(warnings, "tempo not found; quarter=100 draft default applied")
    repeat_jumps, _ = _collect_repeats_and_voltas(measures, warnings)
    navigation_jumps = _navigation_jumps(measures, warnings)
    result: dict[str, Any] = {
        "title": title,
        "totalMeasures": len(measures),
        "sections": _sections(states),
        "jumps": [*repeat_jumps, *navigation_jumps],
        "countIn": {"measures": 1, "useSectionMeter": True},
        "warnings": warnings,
    }
    if anacrusis is not None:
        result["anacrusis"] = anacrusis
    return result
