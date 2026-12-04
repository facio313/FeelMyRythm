"""Read physical bar and note positions from an Audiveris book produced by the worker."""

from __future__ import annotations

import math
import re
import zipfile
from collections import Counter
from fractions import Fraction
from pathlib import Path
from xml.etree.ElementTree import Element

from defusedxml import ElementTree
from defusedxml.common import DefusedXmlException

SHEET_NAME = re.compile(r"sheet#([1-9]\d*)/sheet#\1\.xml")
MAX_SHEET_BYTES = 8 * 1024 * 1024
MAX_TOTAL_SHEET_BYTES = 32 * 1024 * 1024


def _number(node: Element, name: str) -> float:
    value = float(node.attrib[name])
    if not math.isfinite(value):
        raise ValueError("nonfinite Audiveris coordinate")
    return value


def _system_regions(
    system: Element, width: float, height: float, interline: float, page: int, first: int
) -> list[dict[str, object]]:
    staff_points = system.findall("./part/staff/lines/line/point")
    ordinates = [_number(point, "y") for point in staff_points]
    top = max(0.0, (min(ordinates) - interline) / height)
    bottom = min(1.0, (max(ordinates) + interline) / height)
    if bottom <= top:
        raise ValueError("invalid staff bounds")
    regions = []
    for offset, stack in enumerate(system.findall("stack")):
        left, right = _number(stack, "left"), _number(stack, "right")
        if not (0 <= left < right <= width):
            raise ValueError("invalid measure bounds")
        region: dict[str, object] = {
            "page": page,
            "measureNumber": first + offset,
            "rect": {"x": left / width, "y": top, "w": (right - left) / width, "h": bottom - top},
        }
        # Slot time is a whole-note fraction. Its horizontal origin is the left of this stack.
        columns: list[dict[str, float]] = []
        for slot in stack.findall("slot"):
            if "time-offset" not in slot.attrib or "x-offset" not in slot.attrib:
                continue
            quarters = float(Fraction(slot.attrib["time-offset"]) * 4)
            x = (left + _number(slot, "x-offset")) / width
            if (
                not math.isfinite(quarters)
                or quarters < 0
                or not left / width <= x <= right / width
                or (columns and (quarters <= columns[-1]["quarters"] or x < columns[-1]["x"]))
            ):
                columns.clear()
                break
            columns.append({"quarters": quarters, "x": x})
        if columns and len(columns) <= 1024:
            region["noteColumns"] = columns
        regions.append(region)
    return regions


def read_book_regions(book: Path, layouts: list[tuple[int, int]]) -> list[dict[str, object]] | None:
    """Only use geometry when every exported system and bar matches the selected MusicXML."""
    expected = Counter(layouts)
    regions: list[dict[str, object]] = []
    try:
        with zipfile.ZipFile(book) as archive:
            sheets = sorted(
                (int(match[1]), item)
                for item in archive.infolist()
                if (match := SHEET_NAME.fullmatch(item.filename))
            )
            if not sheets or sum(item.file_size for _, item in sheets) > MAX_TOTAL_SHEET_BYTES:
                return None
            for page, item in sheets:
                if item.file_size > MAX_SHEET_BYTES:
                    return None
                sheet = ElementTree.fromstring(archive.read(item))
                picture = sheet.find("picture")
                spacing = sheet.find("scale/interline")
                if picture is None or spacing is None:
                    return None
                width, height = _number(picture, "width"), _number(picture, "height")
                interline = _number(spacing, "main")
                if min(width, height, interline) <= 0:
                    return None
                for system_index, system in enumerate(sheet.findall("./page/system")):
                    found = _system_regions(system, width, height, interline, page, len(regions) + 1)
                    if not found or len(found) != expected.pop((page, system_index), 0):
                        return None
                    regions.extend(found)
        return regions if regions and not expected else None
    except (
        KeyError,
        ValueError,
        OSError,
        OverflowError,
        ZeroDivisionError,
        zipfile.BadZipFile,
        ElementTree.ParseError,
        DefusedXmlException,
    ):
        # Older book formats may still supply a valid MusicXML for the estimated layout.
        return None
