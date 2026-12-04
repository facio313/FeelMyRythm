from __future__ import annotations

import asyncio
import contextlib
import gzip
import heapq
import io
import logging
import os
import re
import shlex
import subprocess
import tempfile
import zipfile
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Protocol
from xml.etree.ElementTree import Element, tostring

from defusedxml import ElementTree
from defusedxml.common import DefusedXmlException
from sqlalchemy import select, update
from sqlalchemy.exc import DataError, IntegrityError

from .accompaniment_file import ensure_accompaniment_row
from .config import Settings
from .db import Database
from .models import OmrDraftJob, Score
from .musicxml import _extract_xml
from .musicxml_alignment import written_measure_axis
from .omr_geometry import read_book_regions
from .omr_image import OmrImageError, omr_image_input
from .storage import ObjectStorage

MAX_ACCOMPANIMENT_BYTES = 8 * 1024 * 1024
MAX_MUSICXML_BYTES = 64 * 1024 * 1024
MAX_EXTRA_MOVEMENTS = 7
MAX_EXTRA_XML_ELEMENTS = 200_000
logger = logging.getLogger(__name__)


class OmrProcessingError(RuntimeError):
    pass


@dataclass(frozen=True)
class OmrDraftResult:
    regions: list[dict[str, object]]
    warnings: list[str]
    music_xml: bytes | None = None
    additional_movement_files: bytes | None = None


class OmrProcessor(Protocol):
    def process(self, source: Path, output_dir: Path) -> OmrDraftResult: ...


def _local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _read_musicxml(path: Path) -> bytes:
    if path.suffix.casefold() != ".mxl":
        if path.stat().st_size > MAX_MUSICXML_BYTES:
            raise OmrProcessingError("Audiveris MusicXML output exceeds the safety limit")
        return path.read_bytes()

    try:
        with zipfile.ZipFile(path) as archive:
            try:
                info = archive.getinfo("META-INF/container.xml")
                if info.file_size > 64 * 1024:
                    raise OmrProcessingError("Audiveris MXL container exceeds the size limit")
                container = ElementTree.fromstring(archive.read(info))
                rootfile = next(
                    node.attrib["full-path"]
                    for node in container.iter()
                    if _local_name(node.tag) == "rootfile" and "full-path" in node.attrib
                )
            except (KeyError, StopIteration, ElementTree.ParseError) as exc:
                raise OmrProcessingError("Audiveris produced an invalid MXL container") from exc
            info = archive.getinfo(rootfile)
            if info.file_size > MAX_MUSICXML_BYTES:
                raise OmrProcessingError("Audiveris MusicXML output exceeds the safety limit")
            return archive.read(info)
    except (OSError, zipfile.BadZipFile, KeyError) as exc:
        raise OmrProcessingError("Audiveris produced an unreadable MXL file") from exc


def _read_score_root(musicxml: bytes) -> Element:
    try:
        return ElementTree.fromstring(musicxml)
    except ElementTree.ParseError as exc:
        raise OmrProcessingError("Audiveris produced invalid MusicXML") from exc


def _accompaniment_xml(root: Element) -> bytes | None:
    # Audiveris writes the worker's absolute input path in two provenance fields.
    for identification in (node for node in root if _local_name(node.tag) == "identification"):
        for child in list(identification):
            if _local_name(child.tag) == "source":
                identification.remove(child)
            elif _local_name(child.tag) == "miscellaneous":
                for field in list(child):
                    if field.get("name") == "source-file":
                        child.remove(field)
    data = tostring(root, encoding="utf-8")
    return data if len(data) <= MAX_ACCOMPANIMENT_BYTES else None


def _movement_order(path: Path) -> tuple[str, int, str]:
    # Audiveris writes score.mvt1.mxl, score.mvt2.mxl, ... score.mvt10.mxl.
    match = re.fullmatch(r"(.+)\.mvt(\d{1,9})", path.stem, re.IGNORECASE)
    if match:
        return str(path.parent / match[1]), int(match[2]), str(path)
    return str(path), 0, str(path)


def _additional_movements(candidates: list[Path], warnings: list[str]) -> bytes | None:
    remaining_input = remaining_xml = remaining_output = MAX_ACCOMPANIMENT_BYTES
    remaining_elements = MAX_EXTRA_XML_ELEMENTS
    saved = 0
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=3) as bundle:
        for ordinal, path in enumerate(
            heapq.nsmallest(MAX_EXTRA_MOVEMENTS, candidates, key=_movement_order), 2
        ):
            try:
                size = path.stat().st_size
                if path.is_symlink() or size > remaining_input:
                    raise ValueError("movement exceeds input budget")
                remaining_input -= size
                # Both the MXL manifest and the declared score entry are checked before inflation.
                xml = _extract_xml(
                    path.read_bytes(), path.name, remaining_xml, standard_compression_only=True
                )
                remaining_xml -= len(xml)
                depth = 0
                root = None
                parser = ElementTree.iterparse(io.BytesIO(xml), events=("start", "end"))
                for event, element in parser:
                    if event == "start":
                        if root is None:
                            root = element
                        depth += 1
                        remaining_elements -= 1
                        if depth > 128 or remaining_elements < 0:
                            raise ValueError("movement exceeds XML complexity budget")
                    else:
                        depth -= 1
                if root is None or not (
                    (
                        _local_name(root.tag) == "score-partwise"
                        and root.find("{*}part/{*}measure") is not None
                    )
                    or (
                        _local_name(root.tag) == "score-timewise"
                        and root.find("{*}measure/{*}part") is not None
                    )
                ):
                    raise ValueError("missing MusicXML score or measures")
                data = _accompaniment_xml(root)
                if data is None or len(data) > remaining_output:
                    raise ValueError("movement exceeds archive budget")
            except (OSError, ValueError, LookupError, ElementTree.ParseError, DefusedXmlException, EOFError):
                warnings.append(
                    f"추가 파일 {ordinal}은 읽을 수 없거나 처리 한도를 넘어 ZIP에서 제외했습니다."
                )
                continue
            remaining_output -= len(data)
            bundle.writestr(f"movement-{ordinal:02}.musicxml", data)
            saved += 1
    if len(candidates) > MAX_EXTRA_MOVEMENTS:
        warnings.append(f"추가 악장 중 처음 {MAX_EXTRA_MOVEMENTS}개 파일까지만 검토했습니다.")
    return archive.getvalue() if saved else None


def _measure_layouts(musicxml: bytes | Element, warnings: list[str] | None = None) -> list[tuple[int, int]]:
    root = _read_score_root(musicxml) if isinstance(musicxml, bytes) else musicxml
    axis = written_measure_axis(root)
    measures = axis.measures
    if not measures:
        raise OmrProcessingError("Audiveris did not recognize any measures")
    if warnings is not None:
        if axis.missing:
            parts = ", ".join(f"{part}: {count}마디" for part, count in axis.missing)
            warnings.append(
                f"인식에서 빠진 마디가 있습니다({parts}). 악보 번호로 위치를 맞췄으며 해당 파트의 빈 마디는 무음입니다."
            )
        elif axis.ambiguous:
            warnings.append(
                "파트마다 마디 수가 다르고 악보 번호가 모호합니다. 첫 파트의 위치를 기준으로 초안을 만들었습니다."
            )

    page = 1
    system = 0
    layouts: list[tuple[int, int]] = []
    for index, measure in enumerate(measures):
        print_node = next(
            (node for node in measure if _local_name(node.tag) == "print"),
            None,
        )
        if index > 0 and print_node is not None and print_node.attrib.get("new-page") == "yes":
            page += 1
            system = 0
        elif index > 0 and print_node is not None and print_node.attrib.get("new-system") == "yes":
            system += 1
        layouts.append((page, system))
    return layouts


def _regions_from_layouts(layouts: list[tuple[int, int]]) -> list[dict[str, object]]:
    systems: dict[tuple[int, int], list[int]] = defaultdict(list)
    for measure_number, layout in enumerate(layouts, start=1):
        systems[layout].append(measure_number)

    systems_per_page: dict[int, int] = defaultdict(int)
    for page, system in systems:
        systems_per_page[page] = max(systems_per_page[page], system + 1)

    regions: list[dict[str, object]] = []
    horizontal_margin = 0.05
    horizontal_gap = 0.004
    vertical_margin = 0.06
    usable_width = 1 - horizontal_margin * 2
    usable_height = 1 - vertical_margin * 2
    for (page, system), measure_numbers in sorted(systems.items()):
        system_count = systems_per_page[page]
        system_slot = usable_height / system_count
        height = min(0.14, system_slot * 0.72)
        y = vertical_margin + system * system_slot + (system_slot - height) / 2
        width = (usable_width - horizontal_gap * (len(measure_numbers) - 1)) / len(measure_numbers)
        if width <= 0:
            raise OmrProcessingError("Audiveris system contains too many measures to map safely")
        for column, measure_number in enumerate(measure_numbers):
            x = horizontal_margin + column * (width + horizontal_gap)
            regions.append(
                {
                    "page": page,
                    "measureNumber": measure_number,
                    "rect": {
                        "x": round(x, 6),
                        "y": round(y, 6),
                        "w": round(width, 6),
                        "h": round(height, 6),
                    },
                }
            )
    return regions


class AudiverisProcessor:
    def __init__(self, settings: Settings) -> None:
        self.command = shlex.split(settings.omr_audiveris_command)
        self.timeout_seconds = settings.omr_timeout_seconds
        self.max_input_bytes = settings.max_upload_bytes

    def process(self, source: Path, output_dir: Path) -> OmrDraftResult:
        # The macOS batch launcher can leave AWT running after writing the score.
        env = os.environ.copy()
        env["JAVA_TOOL_OPTIONS"] = (env.get("JAVA_TOOL_OPTIONS", "") + " -Djava.awt.headless=true").strip()
        try:
            with omr_image_input(source, self.max_input_bytes) as (analysis_source, image_warning):
                completed = subprocess.run(
                    [*self.command, "-batch", "-export", "-output", str(output_dir), str(analysis_source)],
                    env=env,
                    check=False,
                    capture_output=True,
                    text=True,
                    timeout=self.timeout_seconds,
                )
        except OmrImageError as exc:
            raise OmrProcessingError(str(exc)) from exc
        except FileNotFoundError as exc:
            raise OmrProcessingError("Audiveris executable is not installed on the server") from exc
        except subprocess.TimeoutExpired as exc:
            raise OmrProcessingError("Audiveris recognition timed out") from exc
        if completed.returncode != 0:
            raise OmrProcessingError(f"Audiveris recognition failed with exit code {completed.returncode}")

        candidates = sorted(output_dir.rglob("*.mxl"))
        candidates.extend(sorted(output_dir.rglob("*.musicxml")))
        if not candidates:
            candidates = [
                path for path in sorted(output_dir.rglob("*.xml")) if path.name.casefold() != "container.xml"
            ]
        if not candidates:
            raise OmrProcessingError("Audiveris did not export MusicXML")

        xml = _read_musicxml(candidates[0])
        root = _read_score_root(xml)
        warnings = ["OMR은 보조용 초안입니다. 저장하기 전에 음높이와 마디 위치를 확인하세요."]
        if image_warning:
            warnings.append(image_warning)
        layouts = _measure_layouts(root, warnings)
        notes = _accompaniment_xml(root) if len(xml) <= MAX_ACCOMPANIMENT_BYTES else None
        books = list(output_dir.rglob("*.omr"))
        regions = read_book_regions(books[0], layouts, exports=candidates) if len(books) == 1 else None
        if regions is None:
            warnings.append("단·페이지 구분은 Audiveris 결과이며 마디 사각형 좌표는 정규화된 추정값입니다.")
        additional_files = None
        if len(candidates) > 1:
            warnings.append("여러 악장이 인식되어 첫 악장만 표시합니다. 추가 악장은 원본과 대조해 주세요.")
            if notes is not None:
                additional_files = _additional_movements(candidates[1:], warnings)
        if notes is None:
            warnings.append("음표 결과가 8 MiB를 넘어 마디 영역만 보관합니다.")
        return OmrDraftResult(
            regions=regions or _regions_from_layouts(layouts),
            warnings=warnings,
            music_xml=notes,
            additional_movement_files=additional_files,
        )


class OmrDraftManager:
    def __init__(
        self,
        database: Database,
        storage: ObjectStorage,
        settings: Settings,
        processor: OmrProcessor | None = None,
    ) -> None:
        self.database = database
        self.storage = storage
        self.settings = settings
        self.processor = processor or AudiverisProcessor(settings)
        self._loop: asyncio.AbstractEventLoop | None = None
        self.queue: asyncio.Queue[str] = asyncio.Queue()
        self.tasks: list[asyncio.Task[None]] = []
        self.recovery_tasks: set[asyncio.Task[None]] = set()

    def start(self) -> None:
        if not self.settings.omr_enabled or self.tasks:
            return
        self._loop = asyncio.get_running_loop()
        stale_before = datetime.now(UTC) - self._claim_duration()
        with self.database.session_factory() as db:
            db.execute(
                update(OmrDraftJob)
                .where(
                    OmrDraftJob.status == "running",
                    OmrDraftJob.updated_at <= stale_before,
                )
                .values(status="pending", error=None)
            )
            pending = db.scalars(
                select(OmrDraftJob.id).where(OmrDraftJob.status == "pending").order_by(OmrDraftJob.created_at)
            ).all()
            active = db.execute(
                select(OmrDraftJob.id, OmrDraftJob.updated_at).where(OmrDraftJob.status == "running")
            ).all()
            db.commit()
        for job_id in pending:
            self.queue.put_nowait(job_id)
        for job_id, updated_at in active:
            self._schedule_recovery(job_id, updated_at)
        self.tasks = [
            asyncio.create_task(self._worker(), name=f"omr-worker-{index + 1}")
            for index in range(self.settings.omr_worker_count)
        ]

    async def stop(self) -> None:
        self._loop = None
        all_tasks = [*self.tasks, *self.recovery_tasks]
        for task in all_tasks:
            task.cancel()
        for task in all_tasks:
            with contextlib.suppress(asyncio.CancelledError):
                await task
        self.tasks.clear()
        self.recovery_tasks.clear()

    def submit(self, job_id: str) -> None:
        if not self.settings.omr_enabled:
            raise OmrProcessingError("OMR is disabled on this server")
        # A synchronous FastAPI handler submits from another thread after the DB commit.
        loop = self._loop
        if loop is not None:
            loop.call_soon_threadsafe(self.queue.put_nowait, job_id)
        # During shutdown the pending row survives and the next worker start requeues it.

    async def _worker(self) -> None:
        while True:
            job_id = await self.queue.get()
            try:
                try:
                    await asyncio.to_thread(self._process_job, job_id)
                except Exception:
                    logger.exception("OMR worker could not update persistent job state")
                    self._schedule_recovery(job_id, datetime.now(UTC))
                    await asyncio.sleep(5)
                    self.queue.put_nowait(job_id)
            finally:
                self.queue.task_done()

    def _schedule_recovery(self, job_id: str, updated_at: datetime) -> None:
        claimed_at = updated_at.replace(tzinfo=UTC) if updated_at.tzinfo is None else updated_at
        remaining = max(
            0.0,
            (claimed_at + self._claim_duration() - datetime.now(UTC)).total_seconds(),
        )
        task = asyncio.create_task(
            self._recover_running_job(job_id, remaining),
            name=f"omr-recover-{job_id}",
        )
        self.recovery_tasks.add(task)
        task.add_done_callback(self.recovery_tasks.discard)

    async def _recover_running_job(self, job_id: str, delay_seconds: float) -> None:
        await asyncio.sleep(delay_seconds)
        stale_before = datetime.now(UTC) - self._claim_duration()
        with self.database.session_factory() as db:
            result = db.execute(
                update(OmrDraftJob)
                .where(
                    OmrDraftJob.id == job_id,
                    OmrDraftJob.status == "running",
                    OmrDraftJob.updated_at <= stale_before,
                )
                .values(status="pending", error=None)
            )
            recovered = getattr(result, "rowcount", 0) == 1
            db.commit()
        if recovered:
            self.queue.put_nowait(job_id)

    def _claim_duration(self) -> timedelta:
        # Audiveris is bounded by omr_timeout_seconds. The extra minute covers
        # object download and persistent result writes during rolling startup.
        return timedelta(seconds=self.settings.omr_timeout_seconds + 60)

    def _process_job(self, job_id: str) -> None:
        with self.database.session_factory() as db:
            claimed = db.execute(
                update(OmrDraftJob)
                .where(OmrDraftJob.id == job_id, OmrDraftJob.status == "pending")
                .values(status="running", error=None)
            )
            if getattr(claimed, "rowcount", 0) != 1:
                db.rollback()
                return
            job = db.get(OmrDraftJob, job_id)
            assert job is not None
            score = db.get(Score, job.score_id)
            if score is None or score.upload_status != "ready":
                job.status = "failed"
                job.error = "Score is missing or not ready"
                db.commit()
                return
            storage_key = score.storage_key
            filename = score.filename
            score_id = score.id
            db.commit()

        try:
            with tempfile.TemporaryDirectory(prefix="fmr-omr-") as temporary:
                root = Path(temporary)
                source = root / Path(filename).name
                output = root / "output"
                output.mkdir()
                self.storage.download_to(storage_key, source)
                result = self.processor.process(source, output)
        except Exception as exc:
            message = (
                str(exc).strip()
                if isinstance(exc, OmrProcessingError)
                else "OMR processing failed while reading the score or object storage"
            )
            with self.database.session_factory() as db:
                job = db.get(OmrDraftJob, job_id)
                if job is not None:
                    job.status = "failed"
                    job.error = message[:500]
                    db.commit()
            return

        with self.database.session_factory() as db:
            # Use the same parent lock as approval and deletion when replacing the review candidate.
            if db.get_bind().dialect.name == "sqlite":
                db.execute(update(Score).where(Score.id == score_id).values(updated_at=Score.updated_at))
            score = db.scalar(
                select(Score)
                .join(OmrDraftJob, OmrDraftJob.score_id == Score.id)
                .where(OmrDraftJob.id == job_id)
                .with_for_update(of=Score)
            )
            if score is None or score.upload_status != "ready":
                return
            job = db.get(OmrDraftJob, job_id)
            if job is None:
                return
            accepted = False
            if result.music_xml and len(result.music_xml) <= MAX_ACCOMPANIMENT_BYTES:
                asset = ensure_accompaniment_row(db, job.score_id)
                previous = db.get(OmrDraftJob, asset.draft_job_id) if asset.draft_job_id else None
                if previous is None or (previous.created_at, previous.id) <= (job.created_at, job.id):
                    data = gzip.compress(result.music_xml, compresslevel=3, mtime=0)
                    asset.draft_job_id = job.id
                    asset.draft_xml = data
                    accepted = True
                    db.execute(
                        update(OmrDraftJob)
                        .where(
                            OmrDraftJob.score_id == job.score_id,
                            OmrDraftJob.additional_movement_files.is_not(None),
                        )
                        .values(additional_movement_files=None, updated_at=OmrDraftJob.updated_at)
                        .execution_options(synchronize_session=False)
                    )
            job.status = "succeeded"
            job.regions = result.regions
            job.warnings = result.warnings
            job.error = None
            if accepted and result.additional_movement_files:
                db.flush()
                try:
                    with db.begin_nested():
                        job.additional_movement_files = result.additional_movement_files
                        db.flush()
                except (DataError, IntegrityError) as exc:
                    if exc.connection_invalidated:
                        raise
                    job.warnings = [
                        *result.warnings,
                        "추가 악장 ZIP을 저장할 수 없어 첫 악장만 보관했습니다.",
                    ]
            db.commit()
