"""Read labels and verify playable part identifiers from immutable score sources."""

import io
import zlib
from pathlib import Path
from tempfile import TemporaryDirectory

from defusedxml import ElementTree
from defusedxml.common import DefusedXmlException

from .musicxml import _extract_xml, decode_musicxml
from .omr_review import MAX_XML, published_source
from .storage import ObjectStorage


def original_part_ids(storage: ObjectStorage, storage_key: str, filename: str, limit: int) -> set[str]:
    with TemporaryDirectory(prefix="fmr-parts-") as directory:
        target = Path(directory) / "score"
        storage.download_to(storage_key, target)
        with target.open("rb") as stream:
            raw = stream.read(limit + 1)
    xml = decode_musicxml(_extract_xml(raw, filename, limit, standard_compression_only=True))
    return playable_part_ids(xml)


def playable_part_ids(xml: str) -> set[str]:
    """A label alone does not make a part present. Partwise files can omit labels."""
    if len(xml) > MAX_XML or xml.count("<") > 400_000:
        raise ValueError("practice source exceeds accompaniment limits")
    ids: set[str] = set()
    path: list[str] = []
    try:
        for event, element in ElementTree.iterparse(io.StringIO(xml), events=("start", "end")):
            if event == "start":
                path.append(element.tag.rsplit("}", 1)[-1])
                if path == ["score-partwise", "part"] or path == ["score-timewise", "measure", "part"]:
                    identifier = (element.get("id") or "").strip()
                    if not identifier or (len(path) == 2 and identifier in ids):
                        raise ValueError("invalid part identifier")
                    ids.add(identifier)
                    if len(ids) > 256:
                        raise ValueError("too many parts")
            else:
                path.pop()
                element.clear()
    except (ElementTree.ParseError, DefusedXmlException) as exc:
        raise ValueError("invalid MusicXML") from exc
    return ids


def pinned_part_names(job_id: str, compressed: bytes, part_ids: set[str] | None = None) -> dict[str, str]:
    names: dict[str, str] = {}
    try:
        xml = published_source(job_id, compressed).music_xml
        if len(xml) > MAX_XML:
            return {}
        if part_ids is not None:
            part_ids.update(playable_part_ids(xml))
        # Older migrations only need header labels; do not parse the body for those.
        path: list[str] = []
        declared: set[str] = set()
        for event, element in ElementTree.iterparse(io.StringIO(xml), events=("start", "end")):
            tag = element.tag.rsplit("}", 1)[-1]
            if event == "start":
                path.append(tag)
                if len(path) == 1 and tag not in {"score-partwise", "score-timewise"}:
                    break
                if len(path) == 2 and tag in {"part", "measure"}:
                    break
            else:
                if len(path) == 3 and path[1] == "part-list" and tag == "score-part":
                    identifier = (element.get("id") or "").strip()
                    if identifier in declared or len(declared) >= 256:
                        return {}
                    declared.add(identifier)
                    name_element = element.find("{*}part-name")
                    name = "".join(name_element.itertext()).strip() if name_element is not None else ""
                    if 0 < len(identifier) <= 256 and 0 < len(name) <= 256 and identifier != name:
                        names[identifier] = name
                if len(path) == 2 and tag == "part-list":
                    break
                path.pop()
    except (OSError, EOFError, ValueError, zlib.error, ElementTree.ParseError, DefusedXmlException):
        # Legacy source bytes remain untouched. An unreadable label must never replace a playable ID.
        return {}
    return names
