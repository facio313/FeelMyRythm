from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request, status
from redis.exceptions import RedisError
from sqlalchemy import desc, select

from ..access import require_repertoire
from ..dependencies import CurrentUser, DbSession
from ..models import Group, GroupMember, PracticeSession, Project, RepertoireItem, TempoMapRevision
from ..rooms import Room, RoomConflictError, RoomMissingError
from ..schemas import PracticeSessionOut, RoomCreate, RoomOut
from ..serializers import tempo_map_out

router = APIRouter(prefix="/api", tags=["practice rooms"])


def _room_out(room: Room, request: Request, db: DbSession, user: CurrentUser) -> RoomOut:
    # Read labels only for an active group member, after the route's role check.
    # Invitations need this one piece, never the member's entire workspace.
    labels = db.execute(
        select(Group.name, Project.name, RepertoireItem.title)
        .select_from(RepertoireItem)
        .join(Project, Project.id == RepertoireItem.project_id)
        .join(Group, Group.id == Project.group_id)
        .join(GroupMember, GroupMember.group_id == Group.id)
        .where(RepertoireItem.id == room.repertoire_id, GroupMember.user_id == user.id)
    ).one_or_none()
    if labels is None:
        raise HTTPException(status_code=403, detail="room membership required")
    return RoomOut(
        group_name=labels[0],
        project_name=labels[1],
        repertoire_title=labels[2],
        lead_time_ms=request.app.state.settings.room_lead_time_ms,
        room_id=room.room_id,
        repertoire_id=room.repertoire_id,
        leader_id=room.leader_id,
        tempo_map_revision=room.tempo_map_revision,
        expires_at=request.app.state.rooms.expires_at(room),
    )


@router.post("/rooms", response_model=RoomOut, status_code=status.HTTP_201_CREATED)
def create_room(body: RoomCreate, request: Request, db: DbSession, user: CurrentUser) -> RoomOut:
    require_repertoire(db, user, body.repertoire_id, "leader")
    query = select(TempoMapRevision).where(TempoMapRevision.repertoire_id == body.repertoire_id)
    if body.tempo_map_revision is not None:
        query = query.where(TempoMapRevision.revision == body.tempo_map_revision)
    selected = db.scalar(query.order_by(desc(TempoMapRevision.revision)).limit(1))
    if selected is None:
        if body.tempo_map_revision is not None:
            raise HTTPException(status_code=404, detail="tempo map revision not found")
        raise HTTPException(status_code=409, detail="a tempo map is required before opening a room")
    playable = tempo_map_out(selected)
    try:
        room = request.app.state.rooms.create_room(
            repertoire_id=body.repertoire_id,
            leader_id=user.id,
            tempo_map_revision=selected.revision,
            tempo_map=playable.data,
            request_id=body.request_id,
        )
    except RedisError as exc:
        raise HTTPException(status_code=503, detail="room service unavailable, retry this request") from exc
    except RoomConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="the pinned tempo map cannot be played") from exc
    return _room_out(room, request, db, user)


@router.get("/rooms/{room_id}", response_model=RoomOut)
def get_room(room_id: str, request: Request, db: DbSession, user: CurrentUser) -> RoomOut:
    try:
        room = request.app.state.rooms.get(room_id)
    except RoomMissingError as exc:
        raise HTTPException(status_code=404, detail="room not found or expired") from exc
    require_repertoire(db, user, room.repertoire_id)
    return _room_out(room, request, db, user)


@router.get("/repertoire/{repertoire_id}/practice-sessions", response_model=list[PracticeSessionOut])
def list_practice_sessions(repertoire_id: str, db: DbSession, user: CurrentUser) -> list[PracticeSessionOut]:
    require_repertoire(db, user, repertoire_id)
    rows = db.scalars(
        select(PracticeSession)
        .where(PracticeSession.repertoire_id == repertoire_id)
        .order_by(desc(PracticeSession.created_at))
    ).all()
    return [PracticeSessionOut.model_validate(row) for row in rows]


@router.get("/practice-sessions/{session_id}", response_model=PracticeSessionOut)
def get_practice_session(session_id: str, db: DbSession, user: CurrentUser) -> PracticeSessionOut:
    row = db.get(PracticeSession, session_id)
    if row is None:
        raise HTTPException(status_code=404, detail="practice session not found")
    require_repertoire(db, user, row.repertoire_id)
    return PracticeSessionOut.model_validate(row)
