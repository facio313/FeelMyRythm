"""Read only the part list of an immutable approved practice source."""

import io
import zlib

from defusedxml import ElementTree
from defusedxml.common import DefusedXmlException

from .omr_review import MAX_XML, published_source


def pinned_part_names(job_id: str, compressed: bytes) -> dict[str, str]:
    names: dict[str, str] = {}
    try:
        xml = published_source(job_id, compressed).music_xml
        if len(xml) > MAX_XML:
            return {}
        # The score body can contain thousands of measures; labels live in the header.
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
