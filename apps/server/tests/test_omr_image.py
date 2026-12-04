from pathlib import Path
from subprocess import CompletedProcess
from typing import Any

import pytest
from PIL import Image, ImageOps, JpegImagePlugin

from app import omr_image
from app.config import Settings
from app.omr import AudiverisProcessor
from app.omr_image import OmrImageError, omr_image_input


def photo(path: Path, *, orientation: int = 1, progressive: bool = False, auxiliary: bool = False) -> bytes:
    with Image.new("L", (400, 300), 16) as frame, Image.new("L", (400, 300), 240) as other:
        for box, color in [((200, 0, 400, 150), 64), ((0, 150, 200, 300), 128), ((200, 150, 400, 300), 200)]:
            frame.paste(color, box)
        exif = Image.Exif()
        exif[274] = orientation
        exif[315] = "private test metadata"
        if auxiliary:
            frame.save(path, "MPO", save_all=True, append_images=[other], exif=exif)
        else:
            frame.save(path, "JPEG", exif=exif, progressive=progressive)
    return path.read_bytes()


@pytest.fixture
def smaller_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    # Exercise the same libjpeg scaling and orientation with a small original fixture.
    monkeypatch.setattr(omr_image, "AUDIVERIS_MAX_PIXELS", 80_000)
    monkeypatch.setattr(omr_image, "MAX_DECODE_PIXELS", 35_000)
    monkeypatch.setattr(omr_image, "ANALYSIS_EDGE", 80)


def test_regular_jpeg_and_non_jpeg_keep_original_paths_and_bytes(tmp_path: Path) -> None:
    path = tmp_path / "photo.data"
    source = photo(path, orientation=6)
    for original in [source, b"%PDF-1.7", b"\x89PNG\r\n\x1a\n"]:
        path.write_bytes(original)
        with omr_image_input(path, omr_image.MAX_JPEG_BYTES) as (processed, warning):
            assert processed == path and warning is None and path.read_bytes() == original


@pytest.mark.parametrize("orientation", [1, 2, 3, 4, 5, 6, 7, 8])
def test_first_frame_preserves_display_coordinates_and_uses_scaled_decode(
    tmp_path: Path, smaller_limits: None, monkeypatch: pytest.MonkeyPatch, orientation: int
) -> None:
    path = tmp_path / "phone.bin"
    source = photo(path, orientation=orientation, auxiliary=orientation == 6)
    with Image.open(path) as original:
        assert getattr(original, "n_frames", 1) == (2 if orientation == 6 else 1)
        reference = ImageOps.exif_transpose(original).convert("L")
        reference.thumbnail((80, 80))
    decoded: list[tuple[int, int]] = []
    original_load = JpegImagePlugin.JpegImageFile.load

    def tracked_load(self: JpegImagePlugin.JpegImageFile) -> Any:
        decoded.append(self.size)
        return original_load(self)

    monkeypatch.setattr(JpegImagePlugin.JpegImageFile, "load", tracked_load)
    with omr_image_input(path, omr_image.MAX_JPEG_BYTES) as (prepared, warning):
        assert prepared != path and warning and "축소" in warning
        with Image.open(prepared) as actual:
            assert actual.format == "PNG" and not actual.getexif() and actual.size == reference.size
            for x, y in [(0.25, 0.25), (0.75, 0.25), (0.25, 0.75), (0.75, 0.75)]:
                pt = (int(actual.width * x), int(actual.height * y))
                assert actual.getpixel(pt) == reference.getpixel(pt)
        assert decoded and max(w * h for w, h in decoded) <= omr_image.MAX_DECODE_PIXELS
    assert not prepared.exists() and path.read_bytes() == source


def test_keeps_jpeg_color_for_the_recognizers_binarization(tmp_path: Path, smaller_limits: None) -> None:
    source = tmp_path / "color.jpg"
    with Image.new("RGB", (400, 300), (165, 87, 29)) as frame:
        frame.save(source)
    with (
        omr_image_input(source, omr_image.MAX_JPEG_BYTES) as (prepared, warning),
        Image.open(prepared) as color,
    ):
        assert warning and color.mode == "RGB"
        with Image.open(source) as original:
            assert color.getpixel((20, 20)) == original.getpixel((100, 100))


def test_bytes_geometry_and_progressive_buffers_are_bounded_before_decode(
    tmp_path: Path, smaller_limits: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "large.jpg"
    photo(path)
    monkeypatch.setattr(JpegImagePlugin.JpegImageFile, "load", lambda self: pytest.fail("full raster loaded"))
    with pytest.raises(OmrImageError, match="용량"), omr_image_input(path, 10):
        pytest.fail()
    for limit, cap in [("MAX_SOURCE_EDGE", 299), ("MAX_SOURCE_PIXELS", 100_000)]:
        with monkeypatch.context() as local:
            local.setattr(omr_image, limit, cap)
            with pytest.raises(OmrImageError, match="너무 큽니다"), omr_image_input(path, 100_000):
                pytest.fail()
    photo(path, progressive=True)
    with pytest.raises(OmrImageError, match="프로그레시브"), omr_image_input(path, 100_000):
        pytest.fail()


def test_app_runs_the_temporary_image_and_returns_its_warning(
    tmp_path: Path, smaller_limits: None, monkeypatch: pytest.MonkeyPatch, settings: Settings
) -> None:
    path = tmp_path / "upload.jpeg"
    original = photo(path, orientation=6)
    out = tmp_path / "out"
    out.mkdir()
    observed: list[Path] = []

    def run(command: list[str], **_: Any) -> CompletedProcess[str]:
        observed.append(Path(command[-1]))
        with Image.open(observed[-1]) as source:
            assert source.size == (60, 80)
        (out / "report.musicxml").write_text(
            '<score-partwise><part id="p"><measure number="1"/></part></score-partwise>'
        )
        return CompletedProcess(command, 0)

    monkeypatch.setattr("app.omr.subprocess.run", run)
    draft = AudiverisProcessor(settings).process(path, out)
    assert len(draft.regions) == 1 and draft.music_xml
    assert any("60×80" in message for message in draft.warnings)
    assert original == path.read_bytes() and not observed[0].exists()
