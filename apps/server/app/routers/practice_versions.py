from __future__ import annotations

from uuid import NAMESPACE_URL, uuid4, uuid5

from botocore.exceptions import BotoCoreError, ClientError
from fastapi import APIRouter, HTTPException, Request, Response
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import defer

from ..access import require_score
from ..dependencies import CurrentUser, DbSession
from ..models import (
    GroupMember,
    MeasureMap,
    PracticeAccompanimentSource,
    Score,
    ScoreAccompaniment,
    SharedPracticeVersion,
    TempoMapRevision,
    User,
)
from ..omr_review import published_source
from ..practice_part_names import original_part_ids, pinned_part_names
from ..schemas import (
    MeasureMapOut,
    PracticeVersionTagUpdate,
    SharedPracticeVersionCreate,
    SharedPracticeVersionOut,
    SharedPracticeVersionSummary,
)
from ..serializers import tempo_map_out

router = APIRouter(prefix="/api/scores/{score_id}/practice-versions", tags=["scores"])


def _ready_score(score_id: str, db: DbSession, user: CurrentUser, *, editing: bool = False) -> Score:
    _, member = require_score(db, user, score_id, "leader" if editing else "member")
    query = select(Score).where(Score.id == score_id, Score.upload_status == "ready")
    if editing:
        if db.get_bind().dialect.name == "sqlite":
            db.execute(update(Score).where(Score.id == score_id).values(updated_at=Score.updated_at))
        else:
            # Role changes lock the target user before updating the membership.
            db.scalar(select(User.id).where(User.id == user.id).with_for_update(read=True))
        # A prior read of the original file may have kept an old membership in the identity map.
        role = db.scalar(
            select(GroupMember.role)
            .join(User)
            .where(
                GroupMember.id == member.id,
                GroupMember.user_id == user.id,
                User.is_active.is_(True),
            )
        )
        if role not in {"owner", "leader"}:
            raise HTTPException(403, "group membership changed")
        query = query.with_for_update().execution_options(populate_existing=True)
    score = db.scalar(query)
    if score is None:
        raise HTTPException(404, "score not found")
    return score


def _version(db: DbSession, score_id: str, version_id: str) -> SharedPracticeVersion:
    row = db.scalar(
        select(SharedPracticeVersion).where(
            SharedPracticeVersion.id == version_id, SharedPracticeVersion.score_id == score_id
        )
    )
    if row is None:
        raise HTTPException(404, "practice version not found")
    return row


@router.get("", response_model=list[SharedPracticeVersionSummary])
def list_versions(score_id: str, db: DbSession, user: CurrentUser) -> list[SharedPracticeVersionSummary]:
    _ready_score(score_id, db, user)
    rows = db.scalars(
        select(SharedPracticeVersion)
        .options(
            defer(SharedPracticeVersion.selected_part_ids, raiseload=True),
            defer(SharedPracticeVersion.selected_part_names, raiseload=True),
        )
        .where(SharedPracticeVersion.score_id == score_id)
        .order_by(SharedPracticeVersion.created_at.desc(), SharedPracticeVersion.id.desc())
    )
    return [SharedPracticeVersionSummary.model_validate(row) for row in rows]


@router.get("/{version_id}", response_model=SharedPracticeVersionOut)
def read_version(
    score_id: str, version_id: str, db: DbSession, user: CurrentUser
) -> SharedPracticeVersionOut:
    _ready_score(score_id, db, user)
    row = _version(db, score_id, version_id)
    source = db.get(PracticeAccompanimentSource, row.source_id) if row.source_id else None
    return SharedPracticeVersionOut(
        **SharedPracticeVersionSummary.model_validate(row).model_dump(),
        selected_part_ids=row.selected_part_ids,
        selected_part_names=row.selected_part_names if not row.approved_job_id or source else {},
        measure_map=MeasureMapOut.model_validate(row.measure_map) if row.measure_map else None,
        approved_job_id=row.approved_job_id,
        accompaniment=published_source(source.job_id, source.music_xml) if source else None,
    )


def _matches_request(row: SharedPracticeVersion, body: SharedPracticeVersionCreate) -> bool:
    mapping = row.measure_map or {}
    return (
        row.name == body.name
        and row.tempo_map_revision == body.tempo_map_revision
        and row.start_measure == body.start_measure
        and row.with_count_in == body.with_count_in
        and row.with_beat_clicks == body.with_beat_clicks
        and row.concert_a_hz == body.concert_a_hz
        and row.practice_speed_percent == body.practice_speed_percent
        and row.practice_loop
        == (body.practice_loop.model_dump(by_alias=True) if body.practice_loop else None)
        and row.selected_part_ids == body.selected_part_ids
        and (bool(row.approved_job_id) or row.selected_part_names == body.selected_part_names)
        and row.approved_job_id == body.approved_job_id
        and mapping.get("revision", 0) == body.expected_measure_map_revision
        and mapping.get("id") == body.expected_measure_map_id
        and (row.tag_revision > 1 or row.tags == body.tags)
    )


@router.post("", response_model=SharedPracticeVersionSummary, status_code=201)
def create_version(
    score_id: str, body: SharedPracticeVersionCreate, db: DbSession, user: CurrentUser, request: Request
) -> SharedPracticeVersionSummary:
    # Originals are immutable. Verify their body before acquiring the write lock.
    original_parts: set[str] | None = None
    if body.selected_part_ids and not body.approved_job_id:
        original, _ = require_score(db, user, score_id, "leader")
        if original.upload_status != "ready":
            raise HTTPException(404, "score not found")
        if original.filename.casefold().endswith((".xml", ".musicxml", ".mxl", ".musicmxl")):
            try:
                original_parts = original_part_ids(
                    request.app.state.storage,
                    original.storage_key,
                    original.filename,
                    request.app.state.settings.max_upload_bytes,
                )
            except (OSError, ClientError, BotoCoreError) as exc:
                raise HTTPException(
                    503, {"code": "practice_original_unavailable", "message": "cannot check original parts"}
                ) from exc
            except ValueError as exc:
                raise HTTPException(
                    422, {"code": "practice_original_invalid", "message": "invalid score parts"}
                ) from exc
    score = _ready_score(score_id, db, user, editing=True)
    # The score lock serializes retries, including the first insert. Old clients can
    # still intentionally save two identical copies by leaving requestId unset.
    identifier = str(uuid4())
    if body.request_id:
        identifier = str(uuid5(NAMESPACE_URL, f"fmr:practice:{user.id}:{score.id}:{body.request_id}"))
        existing = db.get(SharedPracticeVersion, identifier)
        if existing is not None:
            if existing.score_id != score.id or not _matches_request(existing, body):
                raise HTTPException(
                    409, {"code": "practice_request_changed", "message": "save request changed"}
                )
            return SharedPracticeVersionSummary.model_validate(existing)
    tempo = db.scalar(
        select(TempoMapRevision).where(
            TempoMapRevision.repertoire_id == score.repertoire_id,
            TempoMapRevision.revision == body.tempo_map_revision,
        )
    )
    if tempo is None:
        raise HTTPException(
            409, {"code": "practice_tempo_changed", "message": "requested tempo map revision not found"}
        )
    total_measures = tempo_map_out(tempo).data.total_measures
    if body.start_measure > total_measures:
        raise HTTPException(422, "start measure exceeds the tempo map")
    if body.practice_loop and body.practice_loop.end_measure > total_measures:
        raise HTTPException(422, "practice loop exceeds the tempo map")
    mapping = db.scalar(select(MeasureMap).where(MeasureMap.score_id == score_id))
    if (mapping.id if mapping else None) != body.expected_measure_map_id or (
        mapping.revision if mapping else 0
    ) != body.expected_measure_map_revision:
        raise HTTPException(
            409,
            {"code": "practice_mapping_changed", "message": "measure map changed since opening the score"},
        )
    original_xml = score.filename.casefold().endswith((".xml", ".musicxml", ".mxl", ".musicmxl"))
    if bool(body.approved_job_id) != (bool(body.selected_part_ids) and not original_xml):
        raise HTTPException(422, "PDF and image parts require their approved accompaniment")
    if original_parts is not None and not original_parts.issuperset(body.selected_part_ids):
        raise HTTPException(
            422, {"code": "practice_original_missing_part", "message": "selected part not found"}
        )
    source = None
    names = body.selected_part_names
    if body.approved_job_id:
        approved = db.get(ScoreAccompaniment, score.id)
        if not approved or approved.approved_job_id != body.approved_job_id or not approved.approved_xml:
            raise HTTPException(
                409,
                {"code": "practice_audio_changed", "message": "selected accompaniment is no longer approved"},
            )
        source = db.scalar(
            select(PracticeAccompanimentSource).where(
                PracticeAccompanimentSource.score_id == score_id,
                PracticeAccompanimentSource.job_id == body.approved_job_id,
            )
        )
        if source is None:
            source = PracticeAccompanimentSource(
                score_id=score_id, job_id=body.approved_job_id, music_xml=approved.approved_xml
            )
            db.add(source)
        declared: set[str] = set()
        names = pinned_part_names(source.job_id, source.music_xml, declared)
        if not declared.issuperset(body.selected_part_ids):
            raise HTTPException(422, {"code": "practice_missing_part", "message": "selected part not found"})
    if source is not None:
        # Only a failure while publishing a new accompaniment can be attributed to that source.
        try:
            db.flush()
        except IntegrityError as exc:
            db.rollback()
            raise HTTPException(
                409,
                {"code": "practice_source_changed", "message": "practice source changed; reload and retry"},
            ) from exc
    try:
        version = SharedPracticeVersion(
            id=identifier,
            score_id=score.id,
            kind=score.kind,
            instrument=score.instrument,
            name=body.name,
            tags=body.tags,
            tempo_map_revision=tempo.revision,
            start_measure=body.start_measure,
            with_count_in=body.with_count_in,
            concert_a_hz=body.concert_a_hz,
            practice_speed_percent=body.practice_speed_percent,
            practice_loop=body.practice_loop.model_dump(by_alias=True) if body.practice_loop else None,
            with_beat_clicks=body.with_beat_clicks,
            selected_part_ids=body.selected_part_ids,
            selected_part_names={pid: names[pid] for pid in body.selected_part_ids if pid in names},
            approved_job_id=body.approved_job_id,
            measure_map=MeasureMapOut.model_validate(mapping).model_dump(mode="json", by_alias=True)
            if mapping
            else None,
            source_id=source.id if source else None,
        )
        db.add(version)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            409,
            {"code": "practice_version_conflict", "message": "practice version conflict; reload and retry"},
        ) from exc
    db.refresh(version)
    return SharedPracticeVersionSummary.model_validate(version)


@router.put("/{version_id}/tags", response_model=SharedPracticeVersionSummary)
def update_tags(
    score_id: str, version_id: str, body: PracticeVersionTagUpdate, db: DbSession, user: CurrentUser
) -> SharedPracticeVersionSummary:
    _ready_score(score_id, db, user, editing=True)
    current = _version(db, score_id, version_id)
    if current.tag_revision == body.expected_tag_revision and current.tags == body.tags:
        return SharedPracticeVersionSummary.model_validate(current)
    updated = db.scalar(
        update(SharedPracticeVersion)
        .where(
            SharedPracticeVersion.score_id == score_id,
            SharedPracticeVersion.id == version_id,
            SharedPracticeVersion.tag_revision == body.expected_tag_revision,
        )
        .values(tags=body.tags, tag_revision=SharedPracticeVersion.tag_revision + 1)
        .returning(SharedPracticeVersion)
    )
    if updated is None:
        _version(db, score_id, version_id)
        raise HTTPException(409, "practice version tags changed; reload and retry")
    summary = SharedPracticeVersionSummary.model_validate(updated)
    db.commit()
    return summary


@router.delete("/{version_id}", status_code=204)
def delete_version(score_id: str, version_id: str, db: DbSession, user: CurrentUser) -> Response:
    _ready_score(score_id, db, user, editing=True)
    row = _version(db, score_id, version_id)
    source_id = row.source_id
    db.delete(row)
    db.flush()
    if source_id:
        referenced = (
            select(SharedPracticeVersion.id).where(SharedPracticeVersion.source_id == source_id).exists()
        )
        db.execute(
            delete(PracticeAccompanimentSource).where(
                PracticeAccompanimentSource.id == source_id, ~referenced
            )
        )
    db.commit()
    return Response(status_code=204)
