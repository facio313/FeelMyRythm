from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import JSON, case, exists, func, join, literal, or_, select, true, tuple_, type_coerce

from ..access import require_group
from ..dependencies import CurrentUser, DbSession
from ..models import Project, RepertoireItem, Score, SharedPracticeVersion
from ..schemas import GroupPracticeLibraryEntry, GroupPracticeLibraryPage, VersionTag

router = APIRouter(prefix="/api", tags=["groups and projects"])
PAGE_SIZE = 25
TAG_LIMIT = 24


@router.get("/groups/{group_id}/practice-versions", response_model=GroupPracticeLibraryPage)
def list_group_versions(
    group_id: str,
    db: DbSession,
    user: CurrentUser,
    q: Annotated[str, Query(max_length=120, pattern=r"^[^\x00]*$")] = "",
    tag: Annotated[VersionTag | None, Query()] = None,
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
    scope = (
        join(version, Score, Score.id == version.score_id)
        .join(RepertoireItem, RepertoireItem.id == Score.repertoire_id)
        .join(Project, Project.id == RepertoireItem.project_id)
    )
    visible_scores = (Project.group_id == group_id, Score.upload_status == "ready")
    # NULL identifies a historical row. An explicitly empty saved instrument stays empty.
    kind_at_save = func.coalesce(version.kind, Score.kind)
    instrument_at_save = func.coalesce(version.instrument, Score.instrument)
    postgres = db.get_bind().dialect.name == "postgresql"
    if postgres:
        tag_values = func.json_array_elements_text(version.tags).table_valued("value").render_derived()
    else:
        tag_values = func.json_each(version.tags).table_valued("value")
    # Tags are unique within each version, so a count here is the number of versions using the tag.
    label = tag_values.c.value.collate("C" if postgres else "BINARY")
    popular = (
        select(label.label("tag"))
        .select_from(scope.join(tag_values, true()))
        .where(*visible_scores)
        .group_by(label)
        .order_by(func.count().desc(), label)
        .limit(TAG_LIMIT)
        .subquery()
    )
    aggregate = func.json_agg if postgres else func.json_group_array
    facets = select(type_coerce(aggregate(popular.c.tag), JSON).label("available_tags")).subquery()

    query = (
        select(
            version.id,
            version.name,
            version.created_at,
            version.start_measure,
            version.practice_loop,
            version.practice_speed_percent,
            version.tags,
            version.tag_revision,
            version.selected_part_ids,
            visible_names.label("selected_part_names"),
            Project.name.label("project_name"),
            RepertoireItem.id.label("repertoire_id"),
            RepertoireItem.title.label("repertoire_title"),
            Score.id.label("score_id"),
            Score.filename.label("score_filename"),
            kind_at_save.label("kind"),
            instrument_at_save.label("instrument"),
            version.kind.is_not(None).label("has_saved_score_metadata"),
        )
        .select_from(scope)
        .where(*visible_scores)
    )
    term = q.strip()
    if term:
        if postgres:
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
        tag_terms = {term}
        if term.startswith("#") and len(term) > 1:
            tag_terms.add(term[1:])
        tag_match = exists(
            select(1)
            .select_from(tag_values)
            .where(or_(*(tag_values.c.value.icontains(value, autoescape=True) for value in tag_terms)))
        )
        columns = (version.name, Project.name, RepertoireItem.title, instrument_at_save, Score.filename)
        query = query.where(
            or_(
                *(column.icontains(term, autoescape=True) for column in columns),
                part_match,
                name_match,
                tag_match,
            )
        )
    if tag is not None:
        query = query.where(exists(select(1).select_from(tag_values).where(tag_values.c.value == tag)))
    if kind:
        query = query.where(kind_at_save == kind)
    if cursor:
        try:
            stamp, identifier = cursor.split("~")
            after_time, after_id = datetime.fromisoformat(stamp), str(UUID(identifier))
        except ValueError as exc:
            raise HTTPException(422, "invalid practice library cursor") from exc
        query = query.where(tuple_(version.created_at, version.id) < (after_time, after_id))

    page_rows = query.order_by(version.created_at.desc(), version.id.desc()).limit(PAGE_SIZE + 1).subquery()
    # Keep the group's tag choices even on an empty search page, using the same DB snapshot.
    rows = (
        db.execute(
            select(page_rows, facets.c.available_tags)
            .select_from(facets.outerjoin(page_rows, true()))
            .order_by(page_rows.c.created_at.desc(), page_rows.c.id.desc())
        )
        .mappings()
        .all()
    )
    page = [row for row in rows[:PAGE_SIZE] if row["id"] is not None]
    versions = [
        GroupPracticeLibraryEntry.model_validate(
            {key: value for key, value in row.items() if key != "available_tags"}
        )
        for row in page
    ]
    next_cursor = None
    if len(rows) > PAGE_SIZE:
        last = page[-1]
        next_cursor = f"{last['created_at'].isoformat()}~{last['id']}"
    return GroupPracticeLibraryPage(
        group_name=group.name,
        versions=versions,
        next_cursor=next_cursor,
        available_tags=rows[0]["available_tags"] or [],
    )
