from __future__ import annotations

from datetime import UTC, datetime
from typing import cast

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .models import (
    Annotation,
    DeviceCalibration,
    Group,
    GroupMember,
    MeasureMap,
    OmrDraftJob,
    PracticeLog,
    Project,
    RepertoireItem,
    Score,
    TempoMapRevision,
    Todo,
    User,
)
from .schemas import (
    AnnotationOut,
    DeviceCalibrationOut,
    GroupMemberOut,
    GroupOut,
    LogAnchor,
    MeasureMapOut,
    OmrDraftOut,
    PracticeLogOut,
    ProjectOut,
    RepertoireOut,
    Role,
    ScoreOut,
    TempoMapOut,
    TodoOut,
    UserOut,
)


def user_out(user: User) -> UserOut:
    return UserOut(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        email_verified_at=user.email_verified_at,
        has_password=user.password_hash is not None,
    )


def group_out(group: Group, membership: GroupMember) -> GroupOut:
    return GroupOut(
        id=group.id,
        name=group.name,
        description=group.description,
        my_role=cast(Role, membership.role),
        created_at=group.created_at,
        updated_at=group.updated_at,
    )


def member_out(member: GroupMember) -> GroupMemberOut:
    return GroupMemberOut(
        user_id=member.user_id,
        email=member.user.email,
        display_name=member.user.display_name,
        role=cast(Role, member.role),
        joined_at=member.joined_at,
    )


def project_out(project: Project) -> ProjectOut:
    return ProjectOut.model_validate(project)


def repertoire_summaries(db: Session, project_id: str, item_id: str | None = None) -> list[RepertoireOut]:
    """Aggregate each child collection once so joins don't multiply counts."""
    scope = RepertoireItem.project_id == project_id
    if item_id is not None:
        scope = scope & (RepertoireItem.id == item_id)
    songs = select(RepertoireItem.id).where(scope)
    scores = (
        select(Score.repertoire_id, func.count().label("amount"))
        .where(Score.repertoire_id.in_(songs), Score.upload_status == "ready")
        .group_by(Score.repertoire_id)
        .subquery()
    )
    todos = (
        select(Todo.repertoire_id, func.count().label("amount"))
        .where(Todo.repertoire_id.in_(songs), Todo.done.is_(False))
        .group_by(Todo.repertoire_id)
        .subquery()
    )
    tempos = (
        select(TempoMapRevision.repertoire_id, func.max(TempoMapRevision.revision).label("latest"))
        .where(TempoMapRevision.repertoire_id.in_(songs))
        .group_by(TempoMapRevision.repertoire_id)
        .subquery()
    )
    rows = db.execute(
        select(RepertoireItem, scores.c.amount, todos.c.amount, tempos.c.latest)
        .outerjoin(scores, scores.c.repertoire_id == RepertoireItem.id)
        .outerjoin(todos, todos.c.repertoire_id == RepertoireItem.id)
        .outerjoin(tempos, tempos.c.repertoire_id == RepertoireItem.id)
        .where(scope)
        .order_by(RepertoireItem.title, RepertoireItem.id)
    )
    return [
        RepertoireOut(
            id=item.id,
            project_id=item.project_id,
            title=item.title,
            composer=item.composer,
            notes=item.notes,
            current_tempo_map_revision=latest or 0,
            score_count=score_count or 0,
            open_todo_count=open_todos or 0,
            created_at=item.created_at,
            updated_at=item.updated_at,
        )
        for item, score_count, open_todos, latest in rows
    ]


def repertoire_out(db: Session, item: RepertoireItem) -> RepertoireOut:
    rows = repertoire_summaries(db, item.project_id, item.id)
    if not rows:
        raise HTTPException(404, "repertoire item not found")
    return rows[0]


def tempo_map_out(row: TempoMapRevision) -> TempoMapOut:
    from .tempo_limits import validate_tempo_performance

    # Never invent missing beats, meter or timing. Map only a complete legacy
    # sections array, deriving identity and revision from its immutable row.
    try:
        if isinstance(row.data, dict) and "segments" in row.data and "sections" not in row.data:
            data = dict(row.data)
            data["sections"] = data.pop("segments")
            data.setdefault("id", row.id)
            data["repertoireItemId"] = row.repertoire_id
            data["revision"] = row.revision
            result = TempoMapOut.model_validate(
                {
                    "id": row.id,
                    "repertoireId": row.repertoire_id,
                    "revision": row.revision,
                    "data": data,
                    "createdById": row.created_by_id,
                    "createdAt": row.created_at,
                }
            )
        else:
            result = TempoMapOut.model_validate(row)
        validate_tempo_performance(result.data)
        return result
    except (ValueError, OverflowError) as error:
        raise HTTPException(
            422,
            detail={
                "code": "tempo_map_recovery_required",
                "actualRevision": row.revision,
                "message": "이 버전은 박자나 구간 정보가 부족하거나 지원 범위를 벗어나 재생할 수 없습니다. 리더가 템포맵 편집기에서 새 버전을 만들 수 있습니다.",
            },
        ) from error


def score_out(score: Score) -> ScoreOut:
    return ScoreOut.model_validate(score)


def measure_map_out(row: MeasureMap) -> MeasureMapOut:
    regions = []
    unmapped = []
    # The pre-Alembic seed only retained measure numbers. Never invent page geometry.
    for region in row.regions:
        if (
            isinstance(region, dict)
            and set(region) == {"measure"}
            and type(region["measure"]) is int
            and region["measure"] >= 1
        ):
            unmapped.append(region["measure"])
        else:
            regions.append(region)
    try:
        return MeasureMapOut.model_validate(
            {
                "scoreId": row.score_id,
                "id": row.id,
                "revision": row.revision,
                "measureNumberOffset": row.measure_number_offset,
                "updatedAt": row.updated_at,
                "regions": regions,
                "unmappedNumbers": unmapped,
            }
        )
    except ValidationError as exc:
        raise HTTPException(422, "Stored measure positions are invalid and require review") from exc


def omr_draft_out(row: OmrDraftJob) -> OmrDraftOut:
    return OmrDraftOut.model_validate(row)


def annotation_out(row: Annotation, author_name: str | None = None) -> AnnotationOut:
    result = AnnotationOut.model_validate(row)
    result.author_name = author_name
    return result


def journal_time(value: datetime) -> datetime:
    # SQLite strips the time zone from UTC timestamps when reading them back.
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def log_out(row: PracticeLog, author: User) -> PracticeLogOut:
    return PracticeLogOut(
        id=row.id,
        repertoire_id=row.repertoire_id,
        author_id=row.author_id,
        author_name=author.display_name,
        content=row.content,
        anchors=[LogAnchor.model_validate(anchor) for anchor in row.anchors],
        created_at=journal_time(row.created_at),
        updated_at=journal_time(row.updated_at),
    )


def todo_out(row: Todo, *, assignee_display_name: str | None = None) -> TodoOut:
    return TodoOut.model_validate(row).model_copy(
        update={
            "assignee_display_name": assignee_display_name,
            "created_at": journal_time(row.created_at),
            "updated_at": journal_time(row.updated_at),
        }
    )


def calibration_out(row: DeviceCalibration) -> DeviceCalibrationOut:
    return DeviceCalibrationOut.model_validate(row)
