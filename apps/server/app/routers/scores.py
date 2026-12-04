from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query, Request, Response, status
from fastapi.responses import FileResponse
from sqlalchemy import ColumnElement, Select, and_, delete, or_, select, update
from sqlalchemy.exc import IntegrityError
from starlette.concurrency import run_in_threadpool

from ..access import can_edit_annotation, require_repertoire, require_score
from ..accompaniment_file import ensure_accompaniment_row, pack_companion_file, validate_companion_filename
from ..config import Settings
from ..dependencies import CurrentUser, DbSession
from ..models import (
    Annotation,
    GroupMember,
    MeasureMap,
    OmrDraftJob,
    PracticeAccompanimentSource,
    Score,
    ScoreAccompaniment,
    SharedPracticeVersion,
    new_id,
    utcnow,
)
from ..omr import OmrProcessingError
from ..omr_review import MAX_XML, pack_review, published_source, review_candidate
from ..schemas import (
    AccompanimentApproval,
    AccompanimentOut,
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
)
from ..storage_lifecycle import enqueue_promoted_staging_deletion
from .storage_cleanup import enqueue_score_cleanup

router = APIRouter(prefix="/api", tags=["scores"])


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _upload_deadline(score: Score, settings: Settings) -> datetime:
    if score.upload_expires_at is not None:
        return _as_utc(score.upload_expires_at)
    return _as_utc(score.created_at) + timedelta(seconds=settings.legacy_pending_upload_ttl_seconds)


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
        raise HTTPException(status_code=413, detail="score exceeds configured upload limit")
    filename = safe_filename(body.filename)
    content_type = content_type_for(filename, body.content_type)
    if not _allowed_score_content_type(content_type, filename):
        raise HTTPException(status_code=415, detail="unsupported score content type")
    score_id = new_id()
    storage_key = f"scores/{repertoire_id}/{score_id}/{filename}"
    staging_key = f"staging/scores/{score_id}/{uuid.uuid4()}/{filename}"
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
    score = db.scalar(_pending_upload_query(storage_key))
    if score is None or score.size_bytes is None or _as_utc(utcnow()) > _upload_deadline(score, settings):
        db.rollback()
        raise HTTPException(status_code=status.HTTP_410_GONE, detail="upload target is no longer active")
    expected_size = score.size_bytes
    db.rollback()
    temporary = storage.create_temporary_upload_path()
    size = 0
    try:
        with temporary.open("wb") as output:
            async for chunk in request.stream():
                size += len(chunk)
                if size > expected_size:
                    raise HTTPException(status_code=409, detail="upload size differs from presigned size")
                output.write(chunk)
        if size != expected_size:
            raise HTTPException(status_code=409, detail="upload size differs from presigned size")
        score = db.scalar(
            _pending_upload_query(storage_key).with_for_update().execution_options(populate_existing=True)
        )
        if (
            score is None
            or score.size_bytes != expected_size
            or _as_utc(utcnow()) > _upload_deadline(score, settings)
        ):
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_410_GONE,
                detail="upload target is no longer active",
            )
        storage.publish_temporary_upload(temporary, storage_key)
        db.commit()
    finally:
        temporary.unlink(missing_ok=True)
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
    require_score(db, user, score_id, "leader")
    score = db.scalar(select(Score).where(Score.id == score_id).with_for_update())
    if score is None:
        raise HTTPException(status_code=404, detail="score not found")
    if score.size_bytes != body.size_bytes:
        raise HTTPException(status_code=409, detail="uploaded size differs from presigned size")
    if score.upload_status == "ready":
        return score_out(score)
    settings = request.app.state.settings
    if _as_utc(utcnow()) > _upload_deadline(score, settings) + timedelta(
        seconds=settings.pending_upload_grace_seconds
    ):
        raise HTTPException(status_code=409, detail="score upload target has expired")
    staging_key = score.staging_key or score.storage_key
    try:
        request.app.state.storage.promote(staging_key, score.storage_key, body.size_bytes)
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
    score, _ = require_score(db, user, score_id, "leader")
    for field, value in body.model_dump(exclude_unset=True).items():
        setattr(score, field, value)
    db.commit()
    db.refresh(score)
    return score_out(score)


@router.put("/scores/{score_id}/settings", response_model=ScoreSettingsOut)
def update_score_settings(
    score_id: str, body: ScoreSettingsWrite, db: DbSession, user: CurrentUser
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
    db.refresh(score)
    db.refresh(row)
    return ScoreSettingsOut(score=score_out(score), measure_map=measure_map_out(row))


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
        return omr_draft_out(active)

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
    return omr_draft_out(job)


def _current_movement_files(score_id: str, job_id: str) -> ColumnElement[bool]:
    return and_(
        OmrDraftJob.id == job_id,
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
    if can_review and job.status == "succeeded":
        result.has_additional_movement_files = (
            db.scalar(select(OmrDraftJob.id).where(_current_movement_files(job.score_id, job.id))) is not None
        )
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
        select(OmrDraftJob.additional_movement_files).where(_current_movement_files(score_id, job_id))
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
    return AccompanimentStatus(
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
        packed = await run_in_threadpool(pack_companion_file, data, name, source_id)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    score = _lock_score_for_measure_map(db, user, score_id)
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
    score = _lock_score_for_measure_map(db, user, score_id)
    if score.upload_status != "ready":
        raise HTTPException(status_code=404, detail="score not found")
    if body.draft_job_id is None and body.trim_measure_overruns:
        raise HTTPException(422, "교정할 인식 초안을 선택해 주세요.")
    asset = db.get(ScoreAccompaniment, score_id)
    current = asset.approved_job_id if asset else None
    if current == body.draft_job_id:
        if current and asset and asset.approved_xml:
            existing = published_source(current, asset.approved_xml)
            if existing.source_kind == "file":
                raise HTTPException(409, "이 반주는 인식 초안이 아닌 공유한 동반 파일입니다.")
            if existing.trim_measure_overruns != body.trim_measure_overruns:
                raise HTTPException(
                    409, "같은 초안의 승인 방식을 바꾸려면 먼저 기존 반주 공유를 해제해 주세요."
                )
        return Response(status_code=204)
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
            raise HTTPException(
                409, "저장된 연습 버전에 연결된 반주가 다릅니다. 먼저 기존 반주 공유를 해제해 주세요."
            )
        change = change.where(ScoreAccompaniment.draft_job_id == body.draft_job_id).values(
            approved_job_id=body.draft_job_id, approved_xml=source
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
def delete_score(score_id: str, request: Request, db: DbSession, user: CurrentUser) -> Response:
    require_score(db, user, score_id, "leader")
    score = db.scalar(select(Score).where(Score.id == score_id).with_for_update())
    assert score is not None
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
    result = annotation_out(row)
    db.commit()
    request.app.state.annotation_sync.publish(
        score.repertoire_id, result.id, result.author_id, result.revision
    )
    return result


@router.get("/scores/{score_id}/annotations", response_model=list[AnnotationOut])
def list_annotations(score_id: str, db: DbSession, user: CurrentUser) -> list[AnnotationOut]:
    require_score(db, user, score_id)
    rows = db.scalars(
        select(Annotation)
        .where(
            Annotation.score_id == score_id,
            or_(Annotation.scope == "project", Annotation.author_id == user.id),
        )
        .order_by(Annotation.created_at)
    ).all()
    return [annotation_out(row) for row in rows]


@router.get("/repertoire/{repertoire_id}/annotations", response_model=list[AnnotationOut])
def list_repertoire_annotations(repertoire_id: str, db: DbSession, user: CurrentUser) -> list[AnnotationOut]:
    require_repertoire(db, user, repertoire_id)
    rows = db.scalars(
        select(Annotation)
        .join(Score, Score.id == Annotation.score_id)
        .where(
            Score.repertoire_id == repertoire_id,
            or_(Annotation.scope == "project", Annotation.author_id == user.id),
        )
        .order_by(Annotation.created_at, Annotation.id)
    ).all()
    return [annotation_out(row) for row in rows]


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
    return annotation_out(row)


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
        result = annotation_out(updated)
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
