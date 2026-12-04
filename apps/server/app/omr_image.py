"""Prepare one oversized phone JPEG for the OMR worker without modifying its stored original."""

import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from PIL import Image, ImageOps

# Audiveris 5.11 rejects a sheet above 20 million pixels. Keep existing inputs below this cutoff.
AUDIVERIS_MAX_PIXELS = 20_000_000
MAX_JPEG_BYTES = 50 * 1024 * 1024
MAX_SOURCE_PIXELS = 80_000_000
MAX_SOURCE_EDGE = 16_384
MAX_DECODE_PIXELS = 12_500_000
ANALYSIS_EDGE = 3000


class OmrImageError(RuntimeError):
    pass


def _write_large_jpeg(source: Path, path: Path, max_bytes: int) -> str | None:
    if source.stat().st_size > min(max_bytes, MAX_JPEG_BYTES):
        raise OmrImageError("JPEG 파일이 악보 인식의 용량 제한을 초과했습니다.")
    with Image.open(source, formats=["JPEG"]) as image:
        width, height = image.size
        if width * height <= AUDIVERIS_MAX_PIXELS:
            return None
        if width * height > MAX_SOURCE_PIXELS or max(width, height) > MAX_SOURCE_EDGE:
            raise OmrImageError("JPEG가 너무 큽니다. 긴 변 3,000픽셀로 줄인 사본을 사용해 주세요.")
        # Progressive decoders can retain DCT coefficients for the entire source despite scaled output.
        if image.info.get("progressive") or image.info.get("progression"):
            raise OmrImageError("큰 프로그레시브 JPEG는 긴 변 3,000픽셀로 줄인 사본을 사용해 주세요.")
        # Request libjpeg's native 1/2, 1/4 or 1/8 scale before loading any pixels.
        divisor = 2
        while ((width + divisor - 1) // divisor) * ((height + divisor - 1) // divisor) > MAX_DECODE_PIXELS:
            divisor *= 2
        image.draft(None, (max(1, width // divisor), max(1, height // divisor)))
        if image.width * image.height > MAX_DECODE_PIXELS:
            raise OmrImageError("JPEG를 메모리 제한 안에서 축소해 읽을 수 없습니다.")
        image.thumbnail((ANALYSIS_EDGE, ANALYSIS_EDGE), Image.Resampling.LANCZOS)
        # Use the first image only. Bake in the same EXIF orientation used by browser image viewers.
        ImageOps.exif_transpose(image, in_place=True)
        # Retain color for Audiveris' own binarization. A forced grayscale pass lost fine staff marks.
        if image.mode in {"L", "RGB"}:
            image.info.clear()
            image.save(path, format="PNG")
        else:
            with image.convert("RGB") as rgb:
                rgb.info.clear()
                rgb.save(path, format="PNG")
        return (
            f"큰 JPEG의 대표 사진을 표시 방향에 맞춰 {image.width}×{image.height}픽셀로 축소해 인식했습니다. "
            "마디 위치는 원본 사진과 대조해 주세요."
        )


@contextmanager
def omr_image_input(source: Path, max_bytes: int) -> Iterator[tuple[Path, str | None]]:
    try:
        with source.open("rb") as stream:
            jpeg = stream.read(3) == b"\xff\xd8\xff"
    except OSError as exc:
        raise OmrImageError("인식할 악보 원본을 읽을 수 없습니다.") from exc
    if not jpeg:
        yield source, None
        return
    # Keep the scratch image private to this invocation and outside the XML/book output directory.
    with tempfile.TemporaryDirectory(prefix="fmr-omr-jpeg-") as temp:
        path = Path(temp) / "score.png"
        try:
            warning = _write_large_jpeg(source, path, max_bytes)
        except (Image.DecompressionBombError, OSError, SyntaxError, ValueError) as exc:
            raise OmrImageError("JPEG의 크기나 영상 데이터를 안전하게 읽을 수 없습니다.") from exc
        yield (path if warning else source), warning
