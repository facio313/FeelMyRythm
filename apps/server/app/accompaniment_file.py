"""Bounded MusicXML companion uploads and shared draft/approval row creation."""

import gzip
import math
from pathlib import PurePath

from defusedxml import ElementTree
from defusedxml.common import DefusedXmlException
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from .models import ScoreAccompaniment
from .musicxml import decode_musicxml
from .musicxml_percussion import DrumKit, apply_drum_changes, mapped_drum_key, read_drum_kit
from .omr_review import FILE_PREFIX, MAX_XML
from .schemas import AccompanimentOut


def ensure_accompaniment_row(db: Session, score_id: str) -> ScoreAccompaniment:
    # OMR and the first file approval can both be the first writer for a score.
    insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    db.execute(
        insert(ScoreAccompaniment)
        .values(score_id=score_id)
        .on_conflict_do_nothing(index_elements=["score_id"])
    )
    return db.get_one(ScoreAccompaniment, score_id)


def validate_companion_filename(filename: str) -> str:
    name = filename.strip()
    if (
        not name
        or "/" in name
        or "\\" in name
        or any(not char.isprintable() for char in name)
        or PurePath(name).suffix.casefold() not in {".musicxml", ".musicmxl", ".xml", ".mxl"}
    ):
        raise ValueError("확장자가 있는 MusicXML 또는 MXL 파일 이름을 확인해 주세요.")
    return name


def pack_companion_file(content: bytearray, name: str, source_id: str) -> bytes:
    if len(content) > MAX_XML or content.count(b"<") > 400_000:
        raise ValueError("반주 MusicXML의 크기 또는 항목 수 제한을 초과했습니다.")
    try:
        xml = decode_musicxml(content)
        root = ElementTree.fromstring(xml)
    except (UnicodeError, ElementTree.ParseError, DefusedXmlException, ValueError) as exc:
        raise ValueError("올바른 UTF-8 MusicXML 문서를 선택해 주세요.") from exc
    kind = root.tag.rsplit("}", 1)[-1]
    if kind == "score-partwise":
        parts = root.findall("{*}part")
        part_count = len(parts)
        measure_count = sum(len(part.findall("{*}measure")) for part in parts)
        measures = ((part.get("id"), bar) for part in parts for bar in part.iterfind("{*}measure"))
    elif kind == "score-timewise":
        bars = root.findall("{*}measure")
        for number, bar in enumerate(bars, start=1):
            if bar.find("{*}part") is None:
                raise ValueError(
                    f"{number}마디에 파트 정보가 없습니다. 쉬는 마디에도 파트를 포함해 MusicXML을 다시 내보내 주세요."
                )
        parts = root.findall("{*}measure/{*}part")
        measures = ((part.get("id"), part) for part in parts)
        part_count = len({part.get("id") for part in parts})
        measure_count = len(bars) * part_count
    else:
        raise ValueError("MusicXML 총보 또는 파트보 문서를 선택해 주세요.")
    if part_count > 64 or measure_count > 32_000:
        raise ValueError("반주가 64개 파트 또는 전체 32,000개 파트 마디를 초과했습니다.")
    kits: dict[str, DrumKit] = {}
    for part in root.iterfind("{*}part-list/{*}score-part"):
        part_id = (part.get("id") or "").strip()
        if part_id:
            kits[part_id] = {} if part_id in kits else read_drum_kit(part)
    for measure_part_id, measure in measures:
        kit = kits.get((measure_part_id or "").strip(), {})
        for note in measure:
            event = note.tag.rsplit("}", 1)[-1]
            if event != "note":
                if kit and event in {"direction", "sound"}:
                    apply_drum_changes(note, kit)
                continue
            step = note.findtext("{*}pitch/{*}step", "").strip()
            octave = note.findtext("{*}pitch/{*}octave", "").strip()
            if note.find("{*}unpitched") is not None:
                if mapped_drum_key(note, kit) is None:
                    continue
            elif (
                step not in {"A", "B", "C", "D", "E", "F", "G"}
                or len(octave) > 2
                or not octave.lstrip("-").isdecimal()
            ):
                continue
            if any(note.find("{*}" + kind) is not None for kind in ("cue", "rest", "grace")):
                continue
            try:
                duration = float(note.findtext("{*}duration", ""))
            except ValueError:
                continue
            if duration > 0 and math.isfinite(duration):
                source = AccompanimentOut(job_id=source_id, music_xml=xml, source_kind="file", file_name=name)
                return gzip.compress(
                    FILE_PREFIX + source.model_dump_json().encode(), compresslevel=3, mtime=0
                )
    raise ValueError("길이가 있는 음표 중 재생할 음높이나 지원되는 MIDI 타악기 음색을 찾지 못했습니다.")
