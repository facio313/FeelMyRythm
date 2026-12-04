from __future__ import annotations

import subprocess
import zipfile
from pathlib import Path

import pytest

from app import omr_geometry
from app.config import Settings
from app.omr import AudiverisProcessor

# The second scanned sheet ends one movement and starts another further down the same image.
MANIFEST = """<book>
  <sheet number="1"><page id="1"><system/></page></sheet>
  <sheet number="2"><page id="1"><system/></page><page id="2"><system/></page></sheet>
  <score><page sheet-number="1" sheet-page-id="1"/><page sheet-number="2" sheet-page-id="1"/></score>
  <score><page sheet-number="2" sheet-page-id="2"/></score>
</book>"""
LAYOUT = [(1, 0), (2, 0), (2, 0)]


def _page(page_id: int, y: int, bars: int) -> str:
    stacks = "".join(
        f'<stack left="{10 + 40 * i}" right="{50 + 40 * i}"><slot time-offset="1/4" x-offset="12"/></stack>'
        for i in range(bars)
    )
    staff = f'<part><staff><lines><line><point y="{y}"/><point y="{y + 6}"/></line></lines></staff></part>'
    return f'<page id="{page_id}" measure-count="{bars}"><system>{stacks}{staff}</system></page>'


def _write_book(path: Path, manifest: str = MANIFEST, sheet_two: str | None = None) -> list[Path]:
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("book.xml", manifest)
        for sheet, pages in enumerate(
            [_page(1, 40, 1), sheet_two if sheet_two is not None else _page(1, 30, 2) + _page(2, 80, 1)], 1
        ):
            archive.writestr(
                f"sheet#{sheet}/sheet#{sheet}.xml",
                '<sheet><picture width="100" height="100"/><scale><interline main="2"/></scale>'
                f"{pages}</sheet>",
            )
    return [path.with_suffix(f".mvt{n}.musicxml") for n in (1, 2)]


def test_processor_uses_only_first_movement_physical_pages_and_columns(
    tmp_path: Path, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    out = tmp_path / "out"
    out.mkdir()
    first, second = _write_book(out / "score.omr")
    first.write_text(
        '<score-partwise><part id="P1"><measure number="0"/>'
        '<measure number="1"><print new-page="yes"/></measure><measure number="2"/></part></score-partwise>'
    )
    second.write_text('<score-partwise><part id="P1"><measure number="1"/></part></score-partwise>')
    source = tmp_path / "source.pdf"
    source.write_bytes(b"%PDF")
    monkeypatch.setattr(subprocess, "run", lambda *args, **kwargs: subprocess.CompletedProcess([], 0))

    draft = AudiverisProcessor(settings).process(source, out)
    assert [(r["page"], r["measureNumber"]) for r in draft.regions] == [(1, 1), (2, 2), (2, 3)]
    assert [r["rect"]["y"] for r in draft.regions] == [0.38, 0.28, 0.28]
    assert draft.regions[2]["rect"]["x"] == 0.5
    assert draft.regions[2]["noteColumns"] == [{"quarters": 1.0, "x": 0.62}]
    assert draft.additional_movement_files is not None


@pytest.mark.parametrize(
    "manifest, sheet_two",
    [
        (MANIFEST.replace('sheet-number="2" sheet-page-id="2"', 'sheet-number="2" sheet-page-id="1"'), None),
        (MANIFEST.replace('sheet-number="1" sheet-page-id="1"', 'sheet-number="3" sheet-page-id="1"'), None),
        (
            MANIFEST.replace(
                '<sheet number="2"><page id="1"><system/>',
                '<sheet number="2"><page id="1"><system/><system/>',
            ),
            None,
        ),
        (MANIFEST, _page(2, 80, 1) + _page(1, 30, 2)),
        (MANIFEST, _page(1, 30, 2) + _page(1, 80, 1)),
        (MANIFEST, _page(1, 30, 2).replace('measure-count="2"', 'measure-count="4"') + _page(2, 80, 1)),
        ("<!DOCTYPE book [<!ENTITY forbidden 'x'>]><book>&forbidden;</book>", None),
    ],
)
def test_movement_geometry_falls_back_for_ambiguous_manifest_or_physical_pages(
    tmp_path: Path, manifest: str, sheet_two: str | None
) -> None:
    book = tmp_path / "score.omr"
    exports = _write_book(book, manifest, sheet_two)
    assert omr_geometry.read_book_regions(book, LAYOUT, exports=exports) is None


def test_movement_geometry_requires_matching_files_system_layout_and_bounded_archive(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    book = tmp_path / "score.omr"
    first, second = _write_book(book)
    for exports in (
        [second, first],
        [first],
        [first, first.with_suffix(".mxl")],
        [first, tmp_path / "another.mvt2.mxl"],
        [first, tmp_path / "subdir" / second.name],
    ):
        assert omr_geometry.read_book_regions(book, LAYOUT, exports=exports) is None
    assert omr_geometry.read_book_regions(book, [(1, 0), (2, 0), (2, 1)], exports=[first, second]) is None
    with zipfile.ZipFile(book) as archive:
        sheet_bytes = sum(x.file_size for x in archive.infolist() if x.filename != "book.xml")
    monkeypatch.setattr(omr_geometry, "MAX_TOTAL_SHEET_BYTES", sheet_bytes)
    assert omr_geometry.read_book_regions(book, LAYOUT, exports=[first, second]) is None


def test_single_export_still_accepts_a_complete_legacy_book_without_a_manifest(tmp_path: Path) -> None:
    book = tmp_path / "score.omr"
    with zipfile.ZipFile(book, "w") as archive:
        archive.writestr(
            "sheet#1/sheet#1.xml",
            '<sheet><picture width="100" height="100"/><scale><interline main="2"/></scale>'
            + _page(1, 40, 1)
            + "</sheet>",
        )
    regions = omr_geometry.read_book_regions(book, [(1, 0)], exports=[tmp_path / "score.mvt1.mxl"])
    assert regions is not None and len(regions) == 1
    assert regions[0]["noteColumns"] == [{"quarters": 1.0, "x": 0.22}]
