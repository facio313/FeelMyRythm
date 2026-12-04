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
MAX_BOOK_MANIFEST_BYTES = 1024 * 1024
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


def _first_movement_pages(
    archive: zipfile.ZipFile, book: Path, exports: list[Path], sheet_numbers: list[int], remaining_bytes: int
) -> dict[int, dict[int, int]]:
    """Match Audiveris's numbered exports to the ordered logical pages of this book."""
    if exports[0].with_suffix("") != book.with_suffix(".mvt1"):
        raise ValueError("selected file is not this book's first movement")
    entries = [item for item in archive.infolist() if item.filename == "book.xml"]
    if len(entries) != 1 or entries[0].file_size > min(MAX_BOOK_MANIFEST_BYTES, remaining_bytes):
        raise ValueError("missing, ambiguous or oversized book manifest")
    manifest = ElementTree.fromstring(archive.read(entries[0]))
    scores = manifest.findall("score")
    sheets = manifest.findall("sheet")
    if (
        manifest.tag != "book"
        or len(scores) != len(exports)
        or [int(s.attrib["number"]) for s in sheets] != sheet_numbers
    ):
        raise ValueError("export count or physical sheets disagree with the book")
    declared: dict[int, dict[int, int]] = {}
    for sheet in sheets:
        pages: dict[int, int] = {}
        for page in sheet.findall("page"):
            page_id = int(page.attrib["id"])
            if page_id < 1 or page_id in pages:
                raise ValueError("invalid logical page")
            pages[page_id] = len(page.findall("system"))
        declared[int(sheet.attrib["number"])] = pages
    movements = [
        [(int(p.attrib["sheet-number"]), int(p.attrib["sheet-page-id"])) for p in score.findall("page")]
        for score in scores
    ]
    physical_order = [(sheet, page) for sheet, pages in declared.items() for page in pages]
    if not all(movements) or [ref for refs in movements for ref in refs] != physical_order:
        raise ValueError("movement links disagree with the book's physical order")
    export_names = {path.stem for path in exports if path.parent == book.parent}
    if len(export_names) != len(exports) or any(
        f"{book.stem}.mvt{i}" not in export_names for i in range(1, len(scores) + 1)
    ):
        raise ValueError("unrelated or incomplete movement exports")
    first = movements[0]
    if [number for number, _ in first] != list(range(1, len(first) + 1)):
        raise ValueError("MusicXML pages do not map one to one to the first physical sheets")
    return {number: declared[number] for number, _ in first}


def read_book_regions(
    book: Path, layouts: list[tuple[int, int]], *, exports: list[Path] | None = None
) -> list[dict[str, object]] | None:
    """Only use geometry when every exported system and bar matches the selected MusicXML."""
    expected = Counter(layouts)
    regions: list[dict[str, object]] = []
    try:
        with zipfile.ZipFile(book) as archive:
            sheets = sorted(
                (
                    (int(match[1]), item)
                    for item in archive.infolist()
                    if (match := SHEET_NAME.fullmatch(item.filename))
                ),
                key=lambda match: match[0],
            )
            sheet_numbers = [number for number, _ in sheets]
            sheet_bytes = sum(item.file_size for _, item in sheets)
            if (
                not sheets
                or exports == []
                or len(set(sheet_numbers)) != len(sheets)
                or sheet_bytes > MAX_TOTAL_SHEET_BYTES
                or any(item.file_size > MAX_SHEET_BYTES for _, item in sheets)
            ):
                return None
            restricted = None
            if exports and len(exports) > 1:
                restricted = _first_movement_pages(
                    archive, book, exports, sheet_numbers, MAX_TOTAL_SHEET_BYTES - sheet_bytes
                )
            for page, item in sheets:
                if restricted is not None and page not in restricted:
                    continue
                sheet = ElementTree.fromstring(archive.read(item))
                if restricted is None:
                    systems = sheet.findall("./page/system")
                else:
                    logical_pages = sheet.findall("page")
                    ids = [int(p.attrib["id"]) for p in logical_pages]
                    if ids != list(restricted[page]):
                        return None
                    selected = logical_pages[0]
                    systems = selected.findall("system")
                    if len(systems) != restricted[page][ids[0]] or (
                        "measure-count" in selected.attrib
                        and int(selected.attrib["measure-count"])
                        != sum(len(s.findall("stack")) for s in systems)
                    ):
                        return None
                picture = sheet.find("picture")
                spacing = sheet.find("scale/interline")
                if picture is None or spacing is None:
                    return None
                width, height = _number(picture, "width"), _number(picture, "height")
                interline = _number(spacing, "main")
                if min(width, height, interline) <= 0:
                    return None
                for system_index, system in enumerate(systems):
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
