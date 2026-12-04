from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import JSON, case, exists, func, literal, or_, select, tuple_

from ..access import require_group
from ..dependencies import CurrentUser, DbSession
from ..models import Project, RepertoireItem, Score, SharedPracticeVersion
from ..schemas import GroupPracticeLibraryEntry, GroupPracticeLibraryPage

router = APIRouter(prefix="/api", tags=["groups and projects"])
PAGE_SIZE = 25


@router.get("/groups/{group_id}/practice-versions", response_model=GroupPracticeLibraryPage)
def list_group_versions(
    group_id: str,
    db: DbSession,
    user: CurrentUser,
    q: Annotated[str, Query(max_length=120)] = "",
    kind: Literal["full", "part"] | None = None,
    cursor: Annotated[str | None, Query(max_length=90)] = None,
) -> GroupPracticeLibraryPage:
    group, _ = require_group(db, user, group_id)
    version = SharedPracticeVersion
    # Older servers also withdraw a source by deleting it and letting the foreign key become NULL.
    visible_names = case(
        (or_(version.approved_job_id.is_(None), version.source_id.is_not(None)), version.selected_part_names),
        else_=literal({}, type_=JSON),
    )
    query = (
        select(
            version.id,
            version.name,
            version.created_at,
            version.selected_part_ids,
            visible_names.label("selected_part_names"),
            Project.name.label("project_name"),
            RepertoireItem.id.label("repertoire_id"),
            RepertoireItem.title.label("repertoire_title"),
            Score.id.label("score_id"),
            Score.filename.label("score_filename"),
            Score.kind,
            Score.instrument,
        )
        .select_from(version)
        .join(Score, Score.id == version.score_id)
        .join(RepertoireItem, RepertoireItem.id == Score.repertoire_id)
        .join(Project, Project.id == RepertoireItem.project_id)
        .where(Project.group_id == group_id, Score.upload_status == "ready")
    )
    term = q.strip()
    if term:
        if db.get_bind().dialect.name == "postgresql":
            parts = (
                func.json_array_elements_text(version.selected_part_ids)
                .table_valued("value")
                .render_derived()
            )
            names = func.json_each_text(visible_names).table_valued("key", "value")
        else:
            names = func.json_each(visible_names).table_valued("key", "value")
            parts = func.json_each(version.selected_part_ids).table_valued("value")
        part_match = exists(
            select(1).select_from(parts).where(parts.c.value.icontains(term, autoescape=True))
        )
        name_match = exists(
            select(1).select_from(names).where(names.c.value.icontains(term, autoescape=True))
        )
        columns = (version.name, Project.name, RepertoireItem.title, Score.instrument, Score.filename)
        query = query.where(
            or_(*(column.icontains(term, autoescape=True) for column in columns), part_match, name_match)
        )
    if kind:
        query = query.where(Score.kind == kind)
    if cursor:
        try:
            stamp, identifier = cursor.split("~")
            after_time, after_id = datetime.fromisoformat(stamp), str(UUID(identifier))
        except ValueError as exc:
            raise HTTPException(422, "invalid practice library cursor") from exc
        query = query.where(tuple_(version.created_at, version.id) < (after_time, after_id))

    rows = db.execute(query.order_by(version.created_at.desc(), version.id.desc()).limit(PAGE_SIZE + 1)).all()
    page = rows[:PAGE_SIZE]
    versions = [
        GroupPracticeLibraryEntry.model_validate({k: v for k, v in row._mapping.items() if k != "created_at"})
        for row in page
    ]
    next_cursor = None
    if len(rows) > PAGE_SIZE:
        last = page[-1]
        next_cursor = f"{last.created_at.isoformat()}~{last.id}"
    return GroupPracticeLibraryPage(group_name=group.name, versions=versions, next_cursor=next_cursor)
