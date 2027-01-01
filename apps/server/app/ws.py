from __future__ import annotations

import asyncio
import time
from typing import Literal, cast

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import TypeAdapter, ValidationError
from starlette.websockets import WebSocketState

from .access import require_repertoire
from .models import DeviceCalibration
from .redis_rooms import RoomLockTimeoutError
from .rooms import (
    Participant,
    Room,
    RoomConflictError,
    RoomConnectionReplacedError,
    RoomMembershipError,
    RoomMissingError,
    TransportPermissionError,
)
from .schemas import (
    JoinRoomMessage,
    PingMessage,
    ReadyMessage,
    ReportRttMessage,
    Role,
    StartMessage,
    StopMessage,
    WsClientMessage,
)
from .security import authenticate_access_token
from .sso import require_matching_sso_subject, trusted_sso_subject

router = APIRouter(tags=["synchronization"])
client_message_adapter: TypeAdapter[WsClientMessage] = TypeAdapter(WsClientMessage)


async def _error(
    websocket: WebSocket,
    message: str,
    code: str = "INVALID_MESSAGE",
    request_id: str | None = None,
) -> None:
    await websocket.app.state.rooms.send(
        websocket,
        "ERROR",
        {"code": code, "message": message},
        request_id,
    )


async def _synchronize_participant(
    websocket: WebSocket,
    room: Room,
    participant: Participant,
    request_id: str | None,
    *,
    ready: bool | None = None,
) -> Literal["ok", "retry", "closed"]:
    try:
        await websocket.app.state.rooms.synchronize_participant(room, participant, ready=ready)
        return "ok"
    except RoomConnectionReplacedError:
        await websocket.close(code=4000, reason="replaced by a newer connection")
    except RoomMembershipError as exc:
        await _error(websocket, str(exc), "MEMBERSHIP_ENDED", request_id)
        await websocket.close(code=4403)
    except RoomMissingError:
        await _error(websocket, "room not found or expired", "ROOM_NOT_FOUND", request_id)
        await websocket.close(code=4404)
    except RoomLockTimeoutError:
        await _error(websocket, "room state is busy; retry", "ROOM_BUSY", request_id)
        return "retry"
    return "closed"


@router.websocket("/ws/rooms/{room_id}")
async def room_socket(websocket: WebSocket, room_id: str) -> None:
    await websocket.accept()
    four_timestamp_clock = websocket.query_params.get("clock") == "4"
    participant: Participant | None = None
    room = None
    try:
        try:
            raw = await websocket.receive_json()
            first = client_message_adapter.validate_python(raw)
        except (ValidationError, ValueError):
            await _error(websocket, "first frame must be a valid JOIN_ROOM envelope")
            await websocket.close(code=4400)
            return
        if not isinstance(first, JoinRoomMessage) or first.payload.room_id != room_id:
            await _error(websocket, "first frame must JOIN the room in the URL")
            await websocket.close(code=4400)
            return

        try:
            room = await asyncio.to_thread(websocket.app.state.rooms.get, room_id)
        except RoomMissingError:
            await _error(websocket, "room not found or expired", "ROOM_NOT_FOUND", first.request_id)
            await websocket.close(code=4404)
            return

        with websocket.app.state.database.session_factory() as db:
            try:
                user = authenticate_access_token(
                    db,
                    websocket.app.state.settings,
                    first.payload.access_token,
                )
                request_subject = trusted_sso_subject(websocket, websocket.app.state.settings)
                require_matching_sso_subject(user.sso_subject, request_subject)
            except HTTPException:
                await _error(websocket, "authentication or room membership failed", "UNAUTHORIZED")
                await websocket.close(code=4401)
                return
            try:
                _, membership = require_repertoire(db, user, room.repertoire_id)
            except HTTPException:
                await _error(websocket, "room membership required", "MEMBERSHIP_ENDED", first.request_id)
                await websocket.close(code=4403)
                return
            calibrated = first.payload.locally_calibrated
            if first.payload.calibration_id:
                calibration = db.get(DeviceCalibration, first.payload.calibration_id)
                calibrated = calibrated or (calibration is not None and calibration.user_id == user.id)
            participant = Participant(
                websocket=websocket,
                user_id=user.id,
                display_name=user.display_name,
                role=cast(Role, membership.role),
                calibrated=calibrated,
                bluetooth=first.payload.bluetooth,
                resume_id=first.payload.resume_id,
            )
        try:
            await websocket.app.state.rooms.join(room, participant, first.request_id)
        except RoomConnectionReplacedError:
            await websocket.close(code=4000, reason="replaced by a newer connection")
            return
        except RoomMembershipError:
            await websocket.close(code=4403, reason="room membership ended")
            return
        except RoomMissingError:
            await _error(websocket, "room not found or expired", "ROOM_NOT_FOUND", first.request_id)
            await websocket.close(code=4404)
            return
        except RoomLockTimeoutError:
            await _error(websocket, "room state is busy; retry", "ROOM_BUSY", first.request_id)
            await websocket.close(code=1013, reason="room state is busy; retry")
            return

        while websocket.application_state == WebSocketState.CONNECTED:
            raw = await websocket.receive_json()
            server_receive_time_ns = time.time_ns()
            try:
                message = client_message_adapter.validate_python(raw)
            except ValidationError as exc:
                await _error(websocket, f"invalid envelope: {exc.errors()[0]['msg']}")
                continue
            if isinstance(message, JoinRoomMessage):
                await _error(
                    websocket, "JOIN_ROOM is only valid as the first frame", request_id=message.request_id
                )
            elif isinstance(message, PingMessage):
                sync_result = await _synchronize_participant(
                    websocket,
                    room,
                    participant,
                    message.request_id,
                )
                if sync_result != "ok":
                    if sync_result == "closed":
                        break
                    continue
                pong = {"t0": message.payload.t0, "serverReceiveTimeNs": server_receive_time_ns}
                if four_timestamp_clock:
                    pong["serverSendTimeNs"] = time.time_ns()
                await websocket.app.state.rooms.send(websocket, "PONG", pong, message.request_id)
                await websocket.app.state.rooms.send_transport(room, websocket, late_join=False)
            elif isinstance(message, ReportRttMessage):
                participant.rtt_ms = message.payload.rtt_ms
                if message.payload.locally_calibrated is not None:
                    participant.calibrated = message.payload.locally_calibrated
                if message.payload.bluetooth is not None:
                    participant.bluetooth = message.payload.bluetooth
                if room.status == "stopped" and message.payload.stopped_version == room.version:
                    participant.stopped_version = room.version
                sync_result = await _synchronize_participant(
                    websocket,
                    room,
                    participant,
                    message.request_id,
                )
                if sync_result != "ok":
                    if sync_result == "closed":
                        break
                    continue
                await websocket.app.state.rooms.broadcast_roster(room)
            elif isinstance(message, ReadyMessage):
                sync_result = await _synchronize_participant(
                    websocket,
                    room,
                    participant,
                    message.request_id,
                    ready=message.payload.ready,
                )
                if sync_result != "ok":
                    if sync_result == "closed":
                        break
                    continue
                await websocket.app.state.rooms.broadcast_roster(room, message.request_id)
            else:
                try:
                    if isinstance(message, StopMessage):
                        await websocket.app.state.rooms.apply_transport(
                            room,
                            participant,
                            message.type,
                            message.request_id,
                            message.payload.expected_version,
                        )
                    else:
                        await websocket.app.state.rooms.apply_transport(
                            room,
                            participant,
                            message.type,
                            message.request_id,
                            message.payload.expected_version,
                            measure=message.payload.measure,
                            pass_number=message.payload.pass_number,
                            count_in=message.payload.count_in if isinstance(message, StartMessage) else None,
                            duration_ms=message.payload.duration_ms,
                        )
                except RoomConflictError as exc:
                    await _error(websocket, str(exc), "STALE_TRANSPORT", message.request_id)
                    await websocket.app.state.rooms.send_transport(room, websocket, late_join=False)
                except RoomMembershipError as exc:
                    await _error(websocket, str(exc), "MEMBERSHIP_ENDED", message.request_id)
                    await websocket.close(code=4403)
                    break
                except RoomConnectionReplacedError:
                    await websocket.close(code=4000, reason="replaced by a newer connection")
                    break
                except RoomMissingError:
                    await _error(
                        websocket,
                        "room not found or expired",
                        "ROOM_NOT_FOUND",
                        message.request_id,
                    )
                    await websocket.close(code=4404)
                    break
                except RoomLockTimeoutError:
                    await _error(websocket, "room state is busy; retry", "ROOM_BUSY", message.request_id)
                except TransportPermissionError as exc:
                    await websocket.app.state.rooms.broadcast_roster(room)
                    await _error(websocket, str(exc), "FORBIDDEN", message.request_id)
                except ValueError as exc:
                    await _error(websocket, str(exc), "INVALID_ANCHOR", message.request_id)
    except WebSocketDisconnect:
        pass
    finally:
        if room is not None and participant is not None:
            await websocket.app.state.rooms.leave(room, participant.user_id, websocket)
