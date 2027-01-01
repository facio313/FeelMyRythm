from __future__ import annotations

import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated

from anyio import CancelScope, to_thread
from fastapi import APIRouter, HTTPException, Query, Request, Response, status
from fastapi.responses import FileResponse
from sqlalchemy import ColumnElement, Select, and_, delete, or_, select, update
from sqlalchemy.exc import IntegrityError
from starlette.concurrency import run_in_threadpool

from ..access import can_edit_annotation, require_repertoire, require_score
from ..accompaniment_file import ensure_accompaniment_row, pack_companion_file, validate_companion_filename
from ..dependencies import CurrentUser, DbSession
from ..models import (
    Annotation,
    GroupMember,
    MeasureMap,
    OmrDraftJob,
    PracticeAccompanimentSource,
    RepertoireItem,
    Score,
    ScoreAccompaniment,
    SharedPracticeVersion,
    TempoMapRevision,
    User,
    new_id,
    utcnow,
)
from ..omr import OmrProcessingError
from ..omr_review import MAX_XML, pack_review, published_source, review_candidate
from ..schemas import (
    AccompanimentApproval,
    AccompanimentOut,
    AccompanimentReview,
    AccompanimentStatus,
    AnnotationCreate,
    AnnotationOut,
    AnnotationUpdate,
    DownloadUrlOut,
    MeasureMapOut,
    MeasureMapWrite,
    OmrDraftCreate,
    OmrDraftOut,
    ScoreCompleteIn,
    ScoreOut,
    ScorePresignIn,
    ScoreSettingsOut,
    ScoreSettingsSnapshot,
    ScoreSettingsWrite,
    ScoreUpdate,
    UploadTargetOut,
)
from ..security import verify_upload_token
from ..serializers import annotation_out, measure_map_out, omr_draft_out, score_out
from ..storage import (
    LocalObjectStorage,
    ObjectStoragePromotionError,
    content_type_for,
    safe_filename,
    score_object_suffix,
)
from ..storage_capacity import is_storage_full, local_capacity
from ..storage_lifecycle import completion_deadline, enqueue_promoted_staging_deletion, upload_deadline
from .storage_cleanup import enqueue_score_cleanup

router = APIRouter(prefix="/api", tags=["scores"])


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _pending_upload_query(storage_key: str) -> Select[tuple[Score]]:
    return select(Score).where(
        Score.upload_status == "pending",
        or_(
            Score.staging_key == storage_key,
            (Score.staging_key.is_(None) & (Score.storage_key == storage_key)),
        ),
    )


def _lock_score_for_measure_map(db: DbSession, user: CurrentUser, score_id: str) -> Score:
    require_score(db, user, score_id, "leader")
    if db.get_bind().dialect.name == "sqlite":
        # SQLite ignores FOR UPDATE. Reserve the writer without changing score metadata.
        db.execute(update(Score).where(Score.id == score_id).values(updated_at=Score.updated_at))
    score = db.scalar(
        select(Score).where(Score.id == score_id).with_for_update().execution_options(populate_existing=True)
    )
    if score is None:
        raise HTTPException(status_code=404, detail="score not found")
    return score


def _commit_measure_map_write(
    db: DbSession,
    score_id: str,
    expected_revision: int,
    *,
    created: bool,
) -> None:
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        if not created:
            raise
        actual = db.scalar(select(MeasureMap.revision).where(MeasureMap.score_id == score_id)) or 0
        raise HTTPException(
            status_code=409,
            detail={
                "message": "measure map was concurrently updated",
                "expectedRevision": expected_revision,
                "actualRevision": actual,
            },
        ) from exc


def _allowed_score_content_type(content_type: str, filename: str) -> bool:
    extension = Path(filename).suffix.casefold()
    return (
        content_type == "application/pdf"
        or content_type.startswith("image/")
        or content_type
        in {
            "application/xml",
            "text/xml",
            "application/zip",
            "application/vnd.recordare.musicxml+xml",
            "application/vnd.recordare.musicxml",
        }
        or extension in {".musicxml", ".xml", ".mxl", ".musicmxl"}
    )


@router.post(
    "/repertoire/{repertoire_id}/scores/presign",
    response_model=UploadTargetOut,
    status_code=status.HTTP_201_CREATED,
)
def presign_score(
    repertoire_id: str,
    body: ScorePresignIn,
    request: Request,
    db: DbSession,
    user: CurrentUser,
) -> UploadTargetOut:
    require_repertoire(db, user, repertoire_id, "leader")
    if body.size_bytes > request.app.state.settings.max_upload_bytes:
        raise HTTPException(
            status_code=413,
            detail={
                "message": "score exceeds configured upload limit",
                "maxUploadBytes": request.app.state.settings.max_upload_bytes,
            },
        )
    if isinstance(request.app.state.storage, LocalObjectStorage):
        _require_capacity(request)
    filename = safe_filename(body.filename)
    content_type = content_type_for(filename, body.content_type)
    if not _allowed_score_content_type(content_type, filename):
        raise HTTPException(status_code=415, detail="unsupported score content type")
    score_id = new_id()
    object_name = "score" + score_object_suffix(filename, content_type)
    storage_key = f"scores/{repertoire_id}/{score_id}/{object_name}"
    staging_key = f"staging/scores/{score_id}/{uuid.uuid4()}/{object_name}"
    target = request.app.state.storage.create_upload_target(staging_key, content_type, body.size_bytes)
    score = Score(
        id=score_id,
        repertoire_id=repertoire_id,
        kind=body.kind,
        instrument=body.instrument,
        filename=filename,
        content_type=content_type,
        storage_key=storage_key,
        staging_key=staging_key,
        upload_expires_at=target.expires_at,
        size_bytes=body.size_bytes,
        created_by_id=user.id,
    )
    db.add(score)
    db.commit()
    db.refresh(score)
    return UploadTargetOut(
        score_id=score.id,
        storage_key=staging_key,
        upload_url=target.url,
        method=target.method,
        headers=target.headers,
        fields=target.fields,
        expires_at=target.expires_at,
    )


def _capacity_error() -> HTTPException:
    return HTTPException(
        status_code=507, detail="서버 저장 공간이 부족합니다. 새 악보 전송을 멈추고 관리자에게 알려 주세요."
    )


def _require_capacity(request: Request) -> None:
    try:
        if not local_capacity(request.app.state.settings).sufficient:
            raise _capacity_error()
    except OSError as exc:
        if is_storage_full(exc):
            raise _capacity_error() from exc
        raise HTTPException(status_code=503, detail="upload storage unavailable") from exc


@router.put("/uploads/local/{storage_key:path}", status_code=status.HTTP_204_NO_CONTENT)
async def local_upload(
    storage_key: str,
    request: Request,
    db: DbSession,
    token: str = Query(...),
) -> Response:
    settings = request.app.state.settings
    verify_upload_token(settings, token, storage_key)
    storage = request.app.state.storage
    if not isinstance(storage, LocalObjectStorage):
        raise HTTPException(status_code=404, detail="local storage is disabled")
    async with request.app.state.local_transfers:
        try:
            return await _stream_local_upload(request, db, storage, storage_key)
        except OSError as exc:
            if is_storage_full(exc):
                raise _capacity_error() from exc
            raise HTTPException(status_code=503, detail="upload storage unavailable") from exc


async def _stream_local_upload(
    request: Request, db: DbSession, storage: LocalObjectStorage, storage_key: str
) -> Response:
    settings = request.app.state.settings
    limiter = request.app.state.score_upload_workers

    def check_target() -> int:
        score = db.scalar(_pending_upload_query(storage_key))
        try:
            if (
                score is None
                or score.size_bytes is None
                or _as_utc(utcnow()) >= upload_deadline(score, settings)
            ):
                raise HTTPException(
                    status_code=status.HTTP_410_GONE, detail="upload target is no longer active"
                )
            return score.size_bytes
        finally:
            db.rollback()

    expected_size = await to_thread.run_sync(check_target, limiter=limiter)
    await to_thread.run_sync(_require_capacity, request, limiter=limiter)
    temporary = await to_thread.run_sync(storage.create_temporary_upload_path, limiter=limiter)

    def publish() -> None:
        if db.get_bind().dialect.name == "sqlite":
            db.execute(
                update(Score)
                .where(Score.id.in_(_pending_upload_query(storage_key).with_only_columns(Score.id)))
                .values(updated_at=Score.updated_at)
            )
        score = db.scalar(
            _pending_upload_query(storage_key).with_for_update().execution_options(populate_existing=True)
        )
        if (
            score is None
            or score.size_bytes != expected_size
            or _as_utc(utcnow()) >= upload_deadline(score, settings)
        ):
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_410_GONE,
                detail="upload target is no longer active",
            )
        storage.publish_temporary_upload(temporary, storage_key)
        db.commit()

    def cleanup() -> None:
        temporary.unlink(missing_ok=True)

    size = 0
    try:
        output = await to_thread.run_sync(temporary.open, "wb", limiter=limiter)
        try:
            async for chunk in request.stream():
                size += len(chunk)
                if size > expected_size:
                    raise HTTPException(status_code=409, detail="upload size differs from presigned size")
                if chunk:
                    await to_thread.run_sync(output.write, chunk, limiter=limiter)
        finally:
            with CancelScope(shield=True):
                await to_thread.run_sync(output.close, limiter=limiter)
        if size != expected_size:
            raise HTTPException(status_code=409, detail="upload size differs from presigned size")
        await to_thread.run_sync(publish, limiter=limiter)
    finally:
        with CancelScope(shield=True):
            await to_thread.run_sync(cleanup, limiter=limiter)
    return Response(status_code=204)


@router.get("/uploads/local/{storage_key:path}")
def local_download(storage_key: str, request: Request, token: str = Query(...)) -> FileResponse:
    settings = request.app.state.settings
    verify_upload_token(settings, token, storage_key)
    storage = request.app.state.storage
    if not isinstance(storage, LocalObjectStorage):
        raise HTTPException(status_code=404, detail="local storage is disabled")
    path = storage.resolve_key(storage_key)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="object not found")
    return FileResponse(path)


@router.post("/scores/{score_id}/complete", response_model=ScoreOut)
def complete_score(
    score_id: str,
    body: ScoreCompleteIn,
    request: Request,
    db: DbSession,
    user: CurrentUser,
) -> ScoreOut:
    score = _lock_score_for_measure_map(db, user, score_id)
    if score.size_bytes != body.size_bytes:
        raise HTTPException(status_code=409, detail="uploaded size differs from presigned size")
    if score.upload_status == "ready":
        return score_out(score)
    settings = request.app.state.settings
    if _as_utc(utcnow()) >= completion_deadline(score, settings):
        raise HTTPException(status_code=409, detail="score upload target has expired")
    staging_key = score.staging_key or score.storage_key
    try:
        storage = request.app.state.storage
        if isinstance(storage, LocalObjectStorage):
            with request.app.state.local_promotions:
                _require_capacity(request)
                storage.promote(staging_key, score.storage_key, body.size_bytes)
        else:
            storage.promote(staging_key, score.storage_key, body.size_bytes)
    except HTTPException:
        raise
    except OSError as exc:
        if is_storage_full(exc):
            raise _capacity_error() from exc
        raise HTTPException(status_code=503, detail="object storage is temporarily unavailable") from exc
    except ObjectStoragePromotionError as exc:
        raise HTTPException(
            status_code=409,
            detail="uploaded object is missing or has the wrong size",
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="object storage is temporarily unavailable",
        ) from exc
    score.upload_status = "ready"
    enqueue_promoted_staging_deletion(db, score, settings)
    db.commit()
    db.refresh(score)
    return score_out(score)


@router.get("/repertoire/{repertoire_id}/scores", response_model=list[ScoreOut])
def list_scores(repertoire_id: str, db: DbSession, user: CurrentUser) -> list[ScoreOut]:
    require_repertoire(db, user, repertoire_id)
    rows = db.scalars(
        select(Score)
        .where(Score.repertoire_id == repertoire_id, Score.upload_status == "ready")
        .order_by(Score.filename)
    ).all()
    return [score_out(row) for row in rows]


@router.get("/scores/{score_id}", response_model=ScoreOut)
def get_score(score_id: str, db: DbSession, user: CurrentUser) -> ScoreOut:
    score, _ = require_score(db, user, score_id)
    if score.upload_status != "ready":
        raise HTTPException(status_code=404, detail="score not found")
    return score_out(score)


@router.patch("/scores/{score_id}", response_model=ScoreOut)
def update_score(score_id: str, body: ScoreUpdate, db: DbSession, user: CurrentUser) -> ScoreOut:
    score = _lock_score_for_measure_map(db, user, score_id)
    changes = body.model_dump(exclude_unset=True)
    if all(getattr(score, field) == value for field, value in changes.items()):
        return score_out(score)
    for field, value in changes.items():
        setattr(score, field, value)
    # Legacy metadata-only clients participate in the same revision as /settings.
    row = db.scalar(select(MeasureMap).where(MeasureMap.score_id == score_id).with_for_update())
    previous = row.revision if row else 0
    if row is None:
        db.add(
            MeasureMap(
                score_id=score_id, revision=1, regions=[], measure_number_offset=0, updated_by_id=user.id
            )
        )
    else:
        row.revision += 1
        row.updated_by_id = user.id
    _commit_measure_map_write(db, score_id, previous, created=row is None)
    db.refresh(score)
    return score_out(score)


@router.get("/scores/{score_id}/settings", response_model=ScoreSettingsSnapshot)
def get_score_settings(
    score_id: str, db: DbSession, user: CurrentUser, request: Request
) -> ScoreSettingsSnapshot:
    require_score(db, user, score_id)
    # READ COMMITTED gives a consistent view per statement, not per pair of SELECTs.
    pair = db.execute(
        select(Score, MeasureMap)
        .outerjoin(MeasureMap, MeasureMap.score_id == Score.id)
        .where(Score.id == score_id, Score.upload_status == "ready")
        .execution_options(populate_existing=True)
    ).one_or_none()
    if pair is None:
        raise HTTPException(status_code=404, detail="score not found")
    score, row = pair
    return ScoreSettingsSnapshot(
        omr_enabled=request.app.state.settings.omr_enabled,
        score=score_out(score),
        measure_map=measure_map_out(row) if row is not None else None,
    )


@router.put("/scores/{score_id}/settings", response_model=ScoreSettingsOut)
def update_score_settings(
    score_id: str, body: ScoreSettingsWrite, db: DbSession, user: CurrentUser, request: Request
) -> ScoreSettingsOut:
    score = _lock_score_for_measure_map(db, user, score_id)
    row = db.scalar(select(MeasureMap).where(MeasureMap.score_id == score_id).with_for_update())
    actual = row.revision if row else 0
    if body.expected_measure_map_revision != actual:
        raise HTTPException(
            status_code=409,
            detail={
                "message": "measure map revision conflict",
                "expectedRevision": body.expected_measure_map_revision,
                "actualRevision": actual,
            },
        )

    if row is not None and measure_map_out(row).unmapped_numbers:
        raise HTTPException(409, "Confirm the replacement of unmapped measure numbers first")
    score.kind = body.kind
    score.instrument = body.instrument
    regions = [region.model_dump(by_alias=True) for region in body.regions]
    if row is None:
        created = True
        row = MeasureMap(
            score_id=score_id,
            revision=1,
            regions=regions,
            measure_number_offset=body.measure_number_offset,
            updated_by_id=user.id,
        )
        db.add(row)
    else:
        created = False
        row.revision += 1
        row.regions = regions
        row.measure_number_offset = body.measure_number_offset
        row.updated_by_id = user.id

    _commit_measure_map_write(
        db,
        score_id,
        body.expected_measure_map_revision,
        created=created,
    )
    saved = get_score_settings(score_id, db, user, request)
    if saved.measure_map is None:
        raise HTTPException(status_code=409, detail="measure map no longer available")
    return ScoreSettingsOut(score=saved.score, measure_map=saved.measure_map)


@router.get("/scores/{score_id}/download", response_model=DownloadUrlOut)
def score_download(score_id: str, request: Request, db: DbSession, user: CurrentUser) -> DownloadUrlOut:
    score, _ = require_score(db, user, score_id)
    if score.upload_status != "ready":
        raise HTTPException(status_code=409, detail="score upload is not complete")
    url, expires_at = request.app.state.storage.create_download_url(score.storage_key)
    return DownloadUrlOut(url=url, expires_at=expires_at)


@router.post(
    "/scores/{score_id}/omr-drafts",
    response_model=OmrDraftOut,
    status_code=status.HTTP_202_ACCEPTED,
)
def create_omr_draft(
    score_id: str,
    body: OmrDraftCreate,
    request: Request,
    db: DbSession,
    user: CurrentUser,
) -> OmrDraftOut:
    score = _lock_score_for_measure_map(db, user, score_id)
    if score.upload_status != "ready":
        raise HTTPException(status_code=409, detail="score upload is not complete")
    if score.content_type != "application/pdf" and not score.content_type.startswith("image/"):
        raise HTTPException(status_code=415, detail="OMR supports PDF and image scores only")
    if not request.app.state.settings.omr_enabled:
        raise HTTPException(status_code=503, detail="OMR is disabled on this server")

    map_row = db.scalar(select(MeasureMap).where(MeasureMap.score_id == score_id))
    actual_revision = map_row.revision if map_row else 0
    if body.expected_measure_map_revision != actual_revision:
        raise HTTPException(
            status_code=409,
            detail={
                "message": "measure map revision changed before OMR started",
                "expectedRevision": body.expected_measure_map_revision,
                "actualRevision": actual_revision,
            },
        )

    active = db.scalar(
        select(OmrDraftJob)
        .where(
            OmrDraftJob.score_id == score_id,
            OmrDraftJob.expected_measure_map_revision == actual_revision,
            OmrDraftJob.status.in_(("pending", "running")),
        )
        .order_by(OmrDraftJob.created_at.desc(), OmrDraftJob.id.desc())
        .limit(1)
    )
    if active is not None:
        return _review_draft_out(db, active, True)

    job = OmrDraftJob(
        score_id=score_id,
        requested_by_id=user.id,
        expected_measure_map_revision=actual_revision,
    )
    db.add(job)
    db.commit()
    db.refresh(job)
    try:
        request.app.state.omr_drafts.submit(job.id)
    except OmrProcessingError as exc:
        job.status = "failed"
        job.error = str(exc)[:500]
        db.commit()
        db.refresh(job)
    return _review_draft_out(db, job, True)


def _current_movement_files(score_id: str) -> ColumnElement[bool]:
    return and_(
        OmrDraftJob.score_id == score_id,
        OmrDraftJob.status == "succeeded",
        OmrDraftJob.additional_movement_files.is_not(None),
        select(ScoreAccompaniment.score_id)
        .where(
            ScoreAccompaniment.score_id == OmrDraftJob.score_id,
            ScoreAccompaniment.draft_job_id == OmrDraftJob.id,
            ScoreAccompaniment.draft_xml.is_not(None),
        )
        .exists(),
    )


def _review_draft_out(db: DbSession, job: OmrDraftJob, can_review: bool) -> OmrDraftOut:
    result = omr_draft_out(job)
    if can_review:
        retained = db.scalar(select(OmrDraftJob.id).where(_current_movement_files(job.score_id)))
        result.has_additional_movement_files = retained == job.id
        if retained != job.id:
            result.retained_movement_job_id = retained
    return result


@router.get(
    "/scores/{score_id}/omr-drafts/{job_id}/movement-files",
    response_class=Response,
    responses={200: {"content": {"application/zip": {"schema": {"type": "string", "format": "binary"}}}}},
)
def download_additional_movement_files(
    score_id: str, job_id: str, db: DbSession, user: CurrentUser
) -> Response:
    score, _ = require_score(db, user, score_id, "leader")
    if score.upload_status != "ready":
        raise HTTPException(status_code=404, detail="score not found")
    data = db.scalar(
        select(OmrDraftJob.additional_movement_files).where(
            _current_movement_files(score_id), OmrDraftJob.id == job_id
        )
    )
    if data is None:
        raise HTTPException(status_code=404, detail="no additional movement files for this draft")
    return Response(
        data,
        media_type="application/zip",
        headers={
            "Content-Disposition": 'attachment; filename="additional-movements.zip"',
            "Cache-Control": "private, no-store",
        },
    )


@router.get("/scores/{score_id}/omr-drafts/latest", response_model=OmrDraftOut | None)
def latest_omr_draft(score_id: str, db: DbSession, user: CurrentUser) -> OmrDraftOut | None:
    score, _ = require_score(db, user, score_id, "leader")
    if score.upload_status != "ready":
        raise HTTPException(status_code=404, detail="score not found")
    job = db.scalar(
        select(OmrDraftJob)
        .where(OmrDraftJob.score_id == score_id)
        .order_by(OmrDraftJob.created_at.desc(), OmrDraftJob.id.desc())
        .limit(1)
    )
    return _review_draft_out(db, job, True) if job else None


@router.get("/omr-drafts/{job_id}", response_model=OmrDraftOut)
def get_omr_draft(job_id: str, db: DbSession, user: CurrentUser) -> OmrDraftOut:
    job = db.get(OmrDraftJob, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="OMR draft not found")
    score, member = require_score(db, user, job.score_id)
    return _review_draft_out(db, job, score.upload_status == "ready" and member.role in {"owner", "leader"})


@router.get("/scores/{score_id}/accompaniment/status", response_model=AccompanimentStatus)
def accompaniment_status(score_id: str, db: DbSession, user: CurrentUser) -> AccompanimentStatus:
    score, membership = require_score(db, user, score_id)
    if score.upload_status != "ready":
        raise HTTPException(status_code=404, detail="score not found")
    asset = db.get(ScoreAccompaniment, score_id)
    versions = []
    if membership.role in {"leader", "owner"} and asset and asset.approved_job_id:
        versions = list(
            db.scalars(
                select(SharedPracticeVersion.name)
                .where(
                    SharedPracticeVersion.score_id == score_id,
                    SharedPracticeVersion.source_id.is_not(None),
                )
                .order_by(SharedPracticeVersion.created_at.desc())
            )
        )
    return AccompanimentStatus(
        linked_versions=versions,
        draft_job_id=asset.draft_job_id if asset and membership.role in {"owner", "leader"} else None,
        approved_job_id=asset.approved_job_id if asset else None,
    )


@router.get("/scores/{score_id}/accompaniment", response_model=AccompanimentOut | None)
def get_score_accompaniment(
    score_id: str,
    db: DbSession,
    user: CurrentUser,
    draft_job_id: str | None = Query(default=None, alias="draftJobId"),
    trim_measure_overruns: bool = Query(default=False, alias="trimMeasureOverruns"),
) -> AccompanimentOut | None:
    score, _ = require_score(
        db, user, score_id, "leader" if draft_job_id is not None or trim_measure_overruns else "member"
    )
    if score.upload_status != "ready":
        raise HTTPException(status_code=404, detail="score not found")
    asset = db.get(ScoreAccompaniment, score_id)
    if draft_job_id is None:
        if trim_measure_overruns:
            raise HTTPException(422, "교정할 인식 초안을 선택해 주세요.")
        if asset is None or asset.approved_job_id is None or asset.approved_xml is None:
            return None
        return published_source(asset.approved_job_id, asset.approved_xml)
    if asset is None or asset.draft_job_id != draft_job_id or asset.draft_xml is None:
        raise HTTPException(status_code=404, detail="no accompaniment for this draft")
    try:
        return review_candidate(draft_job_id, asset.draft_xml, trim=trim_measure_overruns)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


def _lock_reviewed_score(
    db: DbSession, user: CurrentUser, score_id: str, review: AccompanimentReview | None
) -> Score:
    if review is not None:
        entry, _ = require_score(db, user, score_id, "leader")
        db.scalar(select(RepertoireItem.id).where(RepertoireItem.id == entry.repertoire_id).with_for_update())
    score = _lock_score_for_measure_map(db, user, score_id)
    if review is None:
        return score
    revision = (
        db.scalar(
            select(TempoMapRevision.revision)
            .where(TempoMapRevision.repertoire_id == score.repertoire_id)
            .order_by(TempoMapRevision.revision.desc())
            .limit(1)
        )
        or 0
    )
    mapping = db.scalar(select(MeasureMap.revision).where(MeasureMap.score_id == score_id)) or 0
    if review.tempo_map_revision != revision or review.measure_map_revision != mapping:
        raise HTTPException(409, "score or tempo map changed since accompaniment review")
    return score


@router.put(
    "/scores/{score_id}/accompaniment/file",
    response_model=AccompanimentStatus,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/vnd.recordare.musicxml+xml": {"schema": {"type": "string", "format": "binary"}}
            },
        }
    },
)
async def share_companion_file(
    score_id: str,
    request: Request,
    db: DbSession,
    user: CurrentUser,
    filename: str = Query(min_length=1, max_length=255),
    expected: str | None = Query(default=None, alias="expectedApprovedJobId", min_length=1, max_length=36),
    expected_draft: str | None = Query(default=None, alias="expectedDraftJobId", min_length=1, max_length=36),
    review_json: str | None = Query(default=None, alias="review", max_length=4096),
) -> AccompanimentStatus:
    score, _ = require_score(db, user, score_id, "leader")
    if score.upload_status != "ready":
        raise HTTPException(404, "score not found")
    if score.content_type != "application/pdf" and not score.content_type.startswith("image/"):
        raise HTTPException(422, "동반 파일은 PDF 또는 사진 악보에 공유할 수 있습니다.")
    if request.headers.get("content-type", "").split(";")[0].strip().lower() not in {
        "application/vnd.recordare.musicxml+xml",
        "application/xml",
        "text/xml",
    }:
        raise HTTPException(415, "UTF-8 MusicXML로 전송해 주세요.")
    try:
        name = validate_companion_filename(filename)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    declared = request.headers.get("content-length")
    if declared is not None and not declared.isdecimal():
        raise HTTPException(400, "invalid content length")
    if declared is not None and (len(declared) > 18 or int(declared) > MAX_XML):
        raise HTTPException(413, "반주 MusicXML은 8 MiB 이하여야 합니다.")
    # Keep empty/slow uploads outside the mutation transaction. Recheck access under the score lock.
    db.rollback()
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_XML:
            raise HTTPException(413, "반주 MusicXML은 8 MiB 이하여야 합니다.")
        data.extend(chunk)
    source_id = new_id()
    try:
        review = AccompanimentReview.model_validate_json(review_json) if review_json else None
        packed = await run_in_threadpool(pack_companion_file, data, name, source_id)
        if review:
            published = await run_in_threadpool(published_source, source_id, packed)
            published.review = review
            packed = await run_in_threadpool(pack_review, published)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    score = _lock_reviewed_score(db, user, score_id, review)
    if score.upload_status != "ready":
        raise HTTPException(404, "score not found")
    asset = ensure_accompaniment_row(db, score.id)
    draft_id = asset.draft_job_id
    # OMR completion takes this same score lock before replacing the candidate.
    if expected_draft is not None and draft_id != expected_draft:
        raise HTTPException(409, "recognition changed since review")
    changed = db.scalar(
        update(ScoreAccompaniment)
        .where(ScoreAccompaniment.score_id == score.id, ScoreAccompaniment.approved_job_id == expected)
        .values(approved_job_id=source_id, approved_xml=packed)
        .returning(ScoreAccompaniment.score_id)
    )
    if changed is None:
        db.rollback()
        raise HTTPException(409, "accompaniment changed since review")
    db.commit()
    return AccompanimentStatus(draft_job_id=draft_id, approved_job_id=source_id)


@router.put("/scores/{score_id}/accompaniment", status_code=204)
def approve_score_accompaniment(
    score_id: str, body: AccompanimentApproval, db: DbSession, user: CurrentUser
) -> Response:
    score = _lock_reviewed_score(db, user, score_id, body.review)
    if score.upload_status != "ready":
        raise HTTPException(status_code=404, detail="score not found")
    if body.draft_job_id is None and body.trim_measure_overruns:
        raise HTTPException(422, "교정할 인식 초안을 선택해 주세요.")
    asset = db.get(ScoreAccompaniment, score_id)
    current = asset.approved_job_id if asset else None
    source_id = body.draft_job_id
    if current == body.draft_job_id:
        if not current or not asset or not asset.approved_xml:
            return Response(status_code=204)
        existing = published_source(current, asset.approved_xml)
        if existing.source_kind == "file":
            raise HTTPException(409, "이 반주는 인식 초안이 아닌 공유한 동반 파일입니다.")
        if existing.trim_measure_overruns == body.trim_measure_overruns and (
            not body.review or existing.review == body.review
        ):
            return Response(status_code=204)
        if not body.preserve_versions:
            raise HTTPException(409, "기존 연습 버전을 보존하려면 새 승인본으로 공유해 주세요.")
        source_id = new_id()
    if current != body.expected_approved_job_id:
        raise HTTPException(409, "accompaniment changed since review")
    change = update(ScoreAccompaniment).where(
        ScoreAccompaniment.score_id == score_id,
        ScoreAccompaniment.approved_job_id == body.expected_approved_job_id,
    )
    if body.draft_job_id is None:
        change = change.values(approved_job_id=None, approved_xml=None)
    else:
        if asset is None or asset.draft_job_id != body.draft_job_id or asset.draft_xml is None:
            raise HTTPException(409, "accompaniment changed since review")
        source = asset.draft_xml
        if body.trim_measure_overruns:
            try:
                source = pack_review(review_candidate(body.draft_job_id, source, trim=True))
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
        previous = db.scalar(
            select(PracticeAccompanimentSource).where(
                PracticeAccompanimentSource.score_id == score_id,
                PracticeAccompanimentSource.job_id == body.draft_job_id,
            )
        )
        if (
            previous
            and published_source(previous.job_id, previous.music_xml).trim_measure_overruns
            != body.trim_measure_overruns
        ):
            if not body.preserve_versions:
                raise HTTPException(
                    409, "저장한 연습 버전은 다른 음 길이로 승인했습니다. 새 승인본으로 공유해 주세요."
                )
            source_id = new_id()
        if body.review is not None or source_id != body.draft_job_id:
            published = published_source(body.draft_job_id, source)
            published.job_id = source_id or body.draft_job_id
            published.review = body.review
            source = pack_review(published)
        change = change.where(ScoreAccompaniment.draft_job_id == body.draft_job_id).values(
            approved_job_id=source_id, approved_xml=source
        )
    result = db.execute(change)
    if getattr(result, "rowcount", 0) != 1:
        raise HTTPException(status_code=409, detail="accompaniment changed since review")
    if body.draft_job_id is None:
        db.execute(
            update(SharedPracticeVersion)
            .where(SharedPracticeVersion.score_id == score_id, SharedPracticeVersion.source_id.is_not(None))
            .values(selected_part_names={})
        )
        db.execute(
            delete(PracticeAccompanimentSource).where(PracticeAccompanimentSource.score_id == score_id)
        )
        db.execute(
            delete(ScoreAccompaniment).where(
                ScoreAccompaniment.score_id == score_id,
                ScoreAccompaniment.draft_job_id.is_(None),
                ScoreAccompaniment.approved_job_id.is_(None),
            )
        )
    db.commit()
    return Response(status_code=204)


@router.delete("/scores/{score_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_score(
    score_id: str,
    request: Request,
    db: DbSession,
    user: CurrentUser,
    pending_only: Annotated[bool, Query(alias="pendingOnly")] = False,
) -> Response:
    score = _lock_score_for_measure_map(db, user, score_id)
    if pending_only and score.upload_status != "pending":
        raise HTTPException(status_code=409, detail="score upload is already complete")
    enqueue_score_cleanup(
        db,
        [score],
        request.app.state.settings,
        reason="score",
    )
    db.delete(score)
    db.commit()
    return Response(status_code=204)


@router.get("/scores/{score_id}/measure-map", response_model=MeasureMapOut)
def get_measure_map(score_id: str, db: DbSession, user: CurrentUser) -> MeasureMapOut:
    require_score(db, user, score_id)
    row = db.scalar(select(MeasureMap).where(MeasureMap.score_id == score_id))
    if row is None:
        raise HTTPException(status_code=404, detail="measure map not found")
    return measure_map_out(row)


@router.put("/scores/{score_id}/measure-map", response_model=MeasureMapOut)
def put_measure_map(score_id: str, body: MeasureMapWrite, db: DbSession, user: CurrentUser) -> MeasureMapOut:
    _lock_score_for_measure_map(db, user, score_id)
    row = db.scalar(select(MeasureMap).where(MeasureMap.score_id == score_id).with_for_update())
    actual = row.revision if row else 0
    if body.expected_revision != actual:
        raise HTTPException(
            status_code=409,
            detail={
                "message": "measure map revision conflict",
                "expectedRevision": body.expected_revision,
                "actualRevision": actual,
            },
        )
    if (
        row is not None
        and measure_map_out(row).unmapped_numbers
        and (not body.replace_unmapped or not body.regions)
    ):
        raise HTTPException(409, "Confirm the replacement of unmapped measure numbers first")
    regions = [region.model_dump(by_alias=True) for region in body.regions]
    if row is None:
        created = True
        row = MeasureMap(
            score_id=score_id,
            revision=1,
            regions=regions,
            measure_number_offset=body.measure_number_offset,
            updated_by_id=user.id,
        )
        db.add(row)
    else:
        created = False
        row.revision += 1
        row.regions = regions
        row.measure_number_offset = body.measure_number_offset
        row.updated_by_id = user.id
    _commit_measure_map_write(db, score_id, body.expected_revision, created=created)
    db.refresh(row)
    return measure_map_out(row)


@router.delete("/scores/{score_id}/measure-map", status_code=status.HTTP_204_NO_CONTENT)
def delete_measure_map(score_id: str, db: DbSession, user: CurrentUser) -> Response:
    _lock_score_for_measure_map(db, user, score_id)
    row = db.scalar(select(MeasureMap).where(MeasureMap.score_id == score_id))
    if row is None:
        raise HTTPException(status_code=404, detail="measure map not found")
    db.delete(row)
    db.commit()
    return Response(status_code=204)


@router.post(
    "/scores/{score_id}/annotations",
    response_model=AnnotationOut,
    status_code=status.HTTP_201_CREATED,
)
def create_annotation(
    score_id: str,
    body: AnnotationCreate,
    request: Request,
    db: DbSession,
    user: CurrentUser,
) -> AnnotationOut:
    score, _ = require_score(db, user, score_id)
    row = Annotation(
        score_id=score_id,
        author_id=user.id,
        scope=body.scope,
        data=body.data.model_dump(by_alias=True, exclude_none=True),
    )
    db.add(row)
    db.flush()
    result = annotation_out(row, user.display_name)
    db.commit()
    request.app.state.annotation_sync.publish(
        score.repertoire_id, result.id, result.author_id, result.revision
    )
    return result


@router.get("/scores/{score_id}/annotations", response_model=list[AnnotationOut])
def list_annotations(score_id: str, db: DbSession, user: CurrentUser) -> list[AnnotationOut]:
    require_score(db, user, score_id)
    rows = db.execute(
        select(Annotation, User.display_name)
        .join(User, User.id == Annotation.author_id)
        .where(
            Annotation.score_id == score_id,
            or_(Annotation.scope == "project", Annotation.author_id == user.id),
        )
        .order_by(Annotation.created_at)
    ).all()
    return [annotation_out(row, name) for row, name in rows]


@router.get("/repertoire/{repertoire_id}/annotations", response_model=list[AnnotationOut])
def list_repertoire_annotations(repertoire_id: str, db: DbSession, user: CurrentUser) -> list[AnnotationOut]:
    require_repertoire(db, user, repertoire_id)
    rows = db.execute(
        select(Annotation, User.display_name)
        .join(User, User.id == Annotation.author_id)
        .join(Score, Score.id == Annotation.score_id)
        .where(
            Score.repertoire_id == repertoire_id,
            or_(Annotation.scope == "project", Annotation.author_id == user.id),
        )
        .order_by(Annotation.created_at, Annotation.id)
    ).all()
    return [annotation_out(row, name) for row, name in rows]


def _visible_annotation(annotation_id: str, db: DbSession, user: CurrentUser) -> Annotation:
    row = db.scalar(
        select(Annotation).where(
            Annotation.id == annotation_id,
            or_(Annotation.scope == "project", Annotation.author_id == user.id),
        )
    )
    if row is None:
        raise HTTPException(404, "annotation not found")
    return row


def _editable_annotation(
    annotation_id: str, db: DbSession, user: CurrentUser
) -> tuple[Annotation, Score, GroupMember]:
    row = _visible_annotation(annotation_id, db, user)
    score, membership = require_score(db, user, row.score_id)
    if not can_edit_annotation(row, user, membership):
        raise HTTPException(403, "annotation author or leader role required")
    return row, score, membership


def _revision_conflict(expected: int, actual: int) -> HTTPException:
    return HTTPException(
        409,
        {"message": "annotation revision conflict", "expectedRevision": expected, "actualRevision": actual},
    )


def _annotation_write_conditions(
    row: Annotation, user: CurrentUser, membership: GroupMember
) -> tuple[ColumnElement[bool], ...]:
    # Check the revision and current membership in the write itself, including on SQLite.
    roles = select(GroupMember.user_id).where(
        GroupMember.group_id == membership.group_id, GroupMember.user_id == user.id
    )
    if row.author_id != user.id:
        roles = roles.where(GroupMember.role.in_(("leader", "owner")))
    return (
        Annotation.id == row.id,
        Annotation.revision == row.revision,
        Annotation.scope == row.scope,
        roles.exists(),
    )


@router.get("/annotations/{annotation_id}", response_model=AnnotationOut)
def get_annotation(annotation_id: str, db: DbSession, user: CurrentUser) -> AnnotationOut:
    row = _visible_annotation(annotation_id, db, user)
    require_score(db, user, row.score_id)
    return annotation_out(row, db.scalar(select(User.display_name).where(User.id == row.author_id)))


@router.put("/annotations/{annotation_id}", response_model=AnnotationOut)
async def update_annotation(
    annotation_id: str,
    body: AnnotationUpdate,
    request: Request,
    db: DbSession,
    user: CurrentUser,
) -> AnnotationOut:
    row, score, membership = await run_in_threadpool(_editable_annotation, annotation_id, db, user)
    if body.scope is not None and body.scope != row.scope and row.author_id != user.id:
        raise HTTPException(403, "only the author may change annotation visibility")
    if row.revision != body.expected_revision:
        raise _revision_conflict(body.expected_revision, row.revision)

    previous_scope = row.scope
    conditions = _annotation_write_conditions(row, user, membership)

    def commit() -> AnnotationOut:
        change = (
            update(Annotation)
            .where(*conditions)
            .values(
                data=body.data.model_dump(by_alias=True, exclude_none=True),
                revision=Annotation.revision + 1,
            )
        )
        if body.scope is not None:
            change = change.values(scope=body.scope)
        updated = db.scalar(
            change.returning(Annotation).execution_options(populate_existing=True, synchronize_session=False)
        )
        if updated is None:
            db.rollback()
            current, _, _ = _editable_annotation(annotation_id, db, user)
            raise _revision_conflict(body.expected_revision, current.revision)
        result = annotation_out(
            updated, db.scalar(select(User.display_name).where(User.id == updated.author_id))
        )
        db.commit()
        return result

    repertoire_id = score.repertoire_id
    # Release the reader connection while waiting for a snapshot or socket send to finish.
    await run_in_threadpool(db.rollback)
    hub = request.app.state.annotation_sync
    async with hub.repertoire_lock(repertoire_id):
        result = await run_in_threadpool(commit)
        if previous_scope == "project" and result.scope == "private":
            hub.withdraw_visible_copy(
                repertoire_id, result.id, result.author_id, "project", body.expected_revision
            )
        hub.publish(repertoire_id, result.id, result.author_id, result.revision)
    return result


@router.delete("/annotations/{annotation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_annotation(
    annotation_id: str,
    request: Request,
    db: DbSession,
    user: CurrentUser,
    expected_revision: int | None = Query(default=None, alias="expectedRevision", ge=0),
) -> Response:
    row, score, membership = await run_in_threadpool(_editable_annotation, annotation_id, db, user)
    observed_revision = row.revision
    conditions = _annotation_write_conditions(row, user, membership)
    if expected_revision is not None and expected_revision != observed_revision:
        raise _revision_conflict(expected_revision, observed_revision)

    def commit() -> None:
        removed = db.scalar(
            delete(Annotation)
            .where(*conditions)
            .returning(Annotation.id)
            .execution_options(synchronize_session=False)
        )
        if removed is None:
            db.rollback()
            current, _, _ = _editable_annotation(annotation_id, db, user)
            raise _revision_conflict(observed_revision, current.revision)
        db.commit()

    repertoire_id, author_id, scope = score.repertoire_id, row.author_id, row.scope
    # Release the reader connection while waiting for a snapshot or socket send to finish.
    await run_in_threadpool(db.rollback)
    hub = request.app.state.annotation_sync
    async with hub.repertoire_lock(repertoire_id):
        await run_in_threadpool(commit)
        hub.withdraw_visible_copy(repertoire_id, annotation_id, author_id, scope, observed_revision)
        hub.publish(repertoire_id, annotation_id, author_id, observed_revision)
    return Response(status_code=204)
