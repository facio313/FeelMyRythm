from __future__ import annotations

from fastapi import APIRouter, HTTPException, Response
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError

from ..access import require_score
from ..dependencies import CurrentUser, DbSession
from ..models import (
    MeasureMap,
    PracticeAccompanimentSource,
    Score,
    ScoreAccompaniment,
    SharedPracticeVersion,
    TempoMapRevision,
)
from ..omr_review import published_source
from ..practice_part_names import pinned_part_names
from ..schemas import (
    MeasureMapOut,
    PracticeVersionTagUpdate,
    SharedPracticeVersionCreate,
    SharedPracticeVersionOut,
    SharedPracticeVersionSummary,
)

router = APIRouter(prefix="/api/scores/{score_id}/practice-versions", tags=["scores"])


def _ready_score(score_id: str, db: DbSession, user: CurrentUser, *, editing: bool = False) -> Score:
    require_score(db, user, score_id, "leader" if editing else "member")
    query = select(Score).where(Score.id == score_id, Score.upload_status == "ready")
    if editing:
        if db.get_bind().dialect.name == "sqlite":
            db.execute(update(Score).where(Score.id == score_id).values(updated_at=Score.updated_at))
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


@router.post("", response_model=SharedPracticeVersionSummary, status_code=201)
def create_version(
    score_id: str, body: SharedPracticeVersionCreate, db: DbSession, user: CurrentUser
) -> SharedPracticeVersionSummary:
    score = _ready_score(score_id, db, user, editing=True)
    tempo = db.scalar(
        select(TempoMapRevision).where(
            TempoMapRevision.repertoire_id == score.repertoire_id,
            TempoMapRevision.revision == body.tempo_map_revision,
        )
    )
    if tempo is None:
        raise HTTPException(409, "requested tempo map revision not found")
    if body.start_measure > tempo.data["totalMeasures"]:
        raise HTTPException(422, "start measure exceeds the tempo map")
    if body.practice_loop and body.practice_loop.end_measure > tempo.data["totalMeasures"]:
        raise HTTPException(422, "practice loop exceeds the tempo map")
    mapping = db.scalar(select(MeasureMap).where(MeasureMap.score_id == score_id))
    if (mapping.id if mapping else None) != body.expected_measure_map_id or (
        mapping.revision if mapping else 0
    ) != body.expected_measure_map_revision:
        raise HTTPException(409, "measure map changed since opening the score")
    original_xml = score.filename.casefold().endswith((".xml", ".musicxml", ".mxl", ".musicmxl"))
    if bool(body.approved_job_id) != (bool(body.selected_part_ids) and not original_xml):
        raise HTTPException(422, "PDF and image parts require their approved accompaniment")
    source = None
    names = body.selected_part_names
    if body.approved_job_id:
        approved = db.get(ScoreAccompaniment, score.id)
        if not approved or approved.approved_job_id != body.approved_job_id or not approved.approved_xml:
            raise HTTPException(409, "selected accompaniment is no longer approved")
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
        names = pinned_part_names(source.job_id, source.music_xml)
    try:
        db.flush()
        version = SharedPracticeVersion(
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
        raise HTTPException(409, "practice source changed; reload and retry") from exc
    db.refresh(version)
    return SharedPracticeVersionSummary.model_validate(version)


@router.put("/{version_id}/tags", response_model=SharedPracticeVersionSummary)
def update_tags(
    score_id: str, version_id: str, body: PracticeVersionTagUpdate, db: DbSession, user: CurrentUser
) -> SharedPracticeVersionSummary:
    _ready_score(score_id, db, user, editing=True)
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
