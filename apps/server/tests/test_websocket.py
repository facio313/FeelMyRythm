from __future__ import annotations

import time
from typing import Any

import pytest
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect

from app.rooms import Participant, Room

from .conftest import auth, tempo_map


def _recv_until(socket: WebSocketTestSession, message_type: str, limit: int = 20) -> dict[str, Any]:
    for _ in range(limit):
        message = socket.receive_json()
        if message["type"] == message_type:
            return message
    raise AssertionError(f"did not receive {message_type}")


def _join(
    socket: WebSocketTestSession,
    room_id: str,
    token: str,
    *,
    bluetooth: bool = False,
) -> dict[str, Any]:
    socket.send_json(
        {
            "type": "JOIN_ROOM",
            "requestId": "join-1",
            "payload": {"roomId": room_id, "accessToken": token, "bluetooth": bluetooth},
        }
    )
    joined = _recv_until(socket, "JOINED")
    transport = _recv_until(socket, "TRANSPORT")
    _recv_until(socket, "ROOM_ROSTER")
    assert joined["requestId"] == "join-1"
    return transport


def test_websocket_clock_transport_permissions_roster_revision_and_late_join(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    leader_token = ensemble["leader"]["accessToken"]
    member_token = ensemble["member"]["accessToken"]
    owner_token = ensemble["owner"]["accessToken"]
    leader_headers = auth(leader_token)
    pinned_map = tempo_map(repertoire_id)
    pinned_map["jumps"] = [{"type": "repeat", "startMeasure": 25, "endMeasure": 32, "times": 2}]
    created_map = client.put(
        f"/api/repertoire/{repertoire_id}/tempomap",
        headers=leader_headers,
        json={"expectedRevision": 0, "data": pinned_map},
    )
    assert created_map.status_code == 200
    room_response = client.post("/api/rooms", headers=leader_headers, json={"repertoireId": repertoire_id})
    assert room_response.status_code == 201, room_response.text
    room_id = room_response.json()["roomId"]

    with client.websocket_connect(f"/ws/rooms/{room_id}?clock=4") as member_ws:
        member_transport = _join(member_ws, room_id, member_token, bluetooth=True)
        assert member_transport["payload"]["tempoMapRevision"] == 1
        assert member_transport["payload"]["status"] == "idle"
        assert member_transport["payload"]["anchor"] is None
        assert member_transport["payload"]["serverStartTimeNs"] is None
        with client.websocket_connect(f"/ws/rooms/{room_id}") as leader_ws:
            _join(leader_ws, room_id, leader_token)
            roster = _recv_until(member_ws, "ROOM_ROSTER")
            assert {item["displayName"] for item in roster["payload"]["members"]} == {
                "Leader",
                "Member",
            }

            room_manager = client.app.state.rooms
            synchronize = room_manager.synchronize_participant
            checks: list[int] = []

            async def record_membership_check(
                room: Room, participant: Participant, *, ready: bool | None = None
            ) -> None:
                assert ready is None
                checks.append(time.time_ns())
                await synchronize(room, participant, ready=ready)
                checks.append(time.time_ns())

            with monkeypatch.context() as patch:
                patch.setattr(room_manager, "synchronize_participant", record_membership_check)
                before_ping = time.time_ns()
                member_ws.send_json({"type": "PING", "requestId": "ping-1", "payload": {"t0": 123456}})
                pong = _recv_until(member_ws, "PONG")
            assert pong["requestId"] == "ping-1"
            assert pong["payload"]["t0"] == 123456
            check_start, check_end = checks
            assert before_ping <= pong["payload"]["serverReceiveTimeNs"] <= check_start
            assert check_start < check_end <= pong["payload"]["serverSendTimeNs"] <= time.time_ns()

            leader_ws.send_json({"type": "PING", "payload": {"t0": 20}})
            legacy_pong = _recv_until(leader_ws, "PONG")["payload"]
            assert set(legacy_pong) == {"t0", "serverReceiveTimeNs"}
            assert legacy_pong["t0"] == 20
            _recv_until(leader_ws, "TRANSPORT")

            member_ws.send_json({"type": "READY", "payload": {"ready": True}, "requestId": "ready-1"})
            roster = _recv_until(member_ws, "ROOM_ROSTER")
            ready_member = next(
                item for item in roster["payload"]["members"] if item["displayName"] == "Member"
            )
            assert ready_member["bluetooth"] is True
            assert ready_member["rttMs"] is None
            assert ready_member["ready"] is True

            member_ws.send_json(
                {
                    "type": "CMD_START",
                    "requestId": "member-start",
                    "payload": {"measure": 26, "pass": 1, "countIn": True},
                }
            )
            denied = _recv_until(member_ws, "ERROR")
            assert denied["requestId"] == "member-start"
            assert denied["payload"]["code"] == "FORBIDDEN"

            leader_ws.send_json(
                {
                    "type": "CMD_START",
                    "requestId": "invalid-pass",
                    "payload": {"measure": 12, "pass": 2, "countIn": True},
                }
            )
            invalid_pass = _recv_until(leader_ws, "ERROR")
            assert invalid_pass["requestId"] == "invalid-pass"
            assert invalid_pass["payload"]["code"] == "INVALID_ANCHOR"

            before_start = time.time_ns()
            leader_ws.send_json(
                {
                    "type": "CMD_START",
                    "requestId": "leader-start",
                    "payload": {"measure": 26, "pass": 2, "countIn": True},
                }
            )
            leader_transport = _recv_until(leader_ws, "TRANSPORT")
            member_transport = _recv_until(member_ws, "TRANSPORT")
            for transport in (leader_transport, member_transport):
                assert transport["requestId"] == "leader-start"
                assert transport["payload"]["anchor"] == {"measure": 26, "pass": 2}
                assert transport["payload"]["status"] == "armed"
                assert transport["payload"]["serverStartTimeNs"] > before_start
            assert (
                leader_transport["payload"]["serverStartTimeNs"]
                == member_transport["payload"]["serverStartTimeNs"]
            )

            with client.websocket_connect(f"/ws/rooms/{room_id}") as late_ws:
                late_transport = _join(late_ws, room_id, owner_token)
                assert late_transport["payload"]["lateJoin"]["strategy"] == "next-measure-boundary"
                assert late_transport["payload"]["lateJoin"]["elapsedNs"] >= 0

                updated_map = client.put(
                    f"/api/repertoire/{repertoire_id}/tempomap",
                    headers=leader_headers,
                    json={
                        "expectedRevision": 1,
                        "data": tempo_map(repertoire_id, 1, total_measures=8),
                    },
                )
                assert updated_map.status_code == 200
                room_metadata = client.get(f"/api/rooms/{room_id}", headers=leader_headers)
                assert room_metadata.json()["tempoMapRevision"] == 1

            leader_ws.send_json(
                {
                    "type": "CMD_SEEK",
                    "requestId": "seek-1",
                    "payload": {"measure": 12, "pass": 1, "expectedVersion": 1},
                }
            )
            seek_transport = _recv_until(leader_ws, "TRANSPORT")
            assert seek_transport["payload"]["anchor"] == {
                "measure": 12,
                "pass": 1,
            }
            assert seek_transport["payload"]["tempoMapRevision"] == 1
            _recv_until(member_ws, "TRANSPORT")
            leader_ws.send_json(
                {"type": "CMD_STOP", "payload": {"expectedVersion": 2}, "requestId": "stop-1"}
            )
            assert _recv_until(leader_ws, "TRANSPORT")["payload"]["status"] == "stopped"
            assert _recv_until(member_ws, "TRANSPORT")["payload"]["status"] == "stopped"

    session_rows = client.get(
        f"/api/repertoire/{repertoire_id}/practice-sessions",
        headers=auth(member_token),
    )
    assert session_rows.status_code == 200
    assert session_rows.json()[0]["tempoMapRevision"] == 1


def test_websocket_rejects_nonmember_and_room_ttl_expires(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    leader_headers = auth(ensemble["leader"]["accessToken"])
    assert (
        client.put(
            f"/api/repertoire/{repertoire_id}/tempomap",
            headers=leader_headers,
            json={"expectedRevision": 0, "data": tempo_map(repertoire_id)},
        ).status_code
        == 200
    )
    room_id = client.post("/api/rooms", headers=leader_headers, json={"repertoireId": repertoire_id}).json()[
        "roomId"
    ]
    with client.websocket_connect(f"/ws/rooms/{room_id}") as socket:
        socket.send_json(
            {
                "type": "JOIN_ROOM",
                "payload": {
                    "roomId": room_id,
                    "accessToken": ensemble["outsider"]["accessToken"],
                },
            }
        )
        error = socket.receive_json()
        assert error["type"] == "ERROR"
        assert error["payload"]["code"] == "MEMBERSHIP_ENDED"

    room = client.app.state.rooms.rooms[room_id]
    room.expires_at_ns = 0
    assert client.get(f"/api/rooms/{room_id}", headers=leader_headers).status_code == 404


@pytest.mark.parametrize(("message_type", "payload"), [("READY", {"ready": True}), ("PING", {"t0": 42})])
def test_websocket_rechecks_transport_role_after_demotion(
    client: TestClient, ensemble: dict[str, Any], message_type: str, payload: dict[str, Any]
) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    leader = ensemble["leader"]
    owner = ensemble["owner"]
    group_id = ensemble["group"]["id"]
    assert (
        client.put(
            f"/api/repertoire/{repertoire_id}/tempomap",
            headers=auth(leader["accessToken"]),
            json={"expectedRevision": 0, "data": tempo_map(repertoire_id)},
        ).status_code
        == 200
    )
    room_id = client.post(
        "/api/rooms",
        headers=auth(leader["accessToken"]),
        json={"repertoireId": repertoire_id},
    ).json()["roomId"]

    with client.websocket_connect(f"/ws/rooms/{room_id}?clock=4") as socket:
        _join(socket, room_id, leader["accessToken"])
        demoted = client.patch(
            f"/api/groups/{group_id}/members/{leader['user']['id']}",
            headers=auth(owner["accessToken"]),
            json={"role": "member"},
        )
        assert demoted.status_code == 200
        socket.send_json(
            {
                "type": "CMD_START",
                "requestId": "stale-leader",
                "payload": {"measure": 1, "pass": 1, "countIn": True},
            }
        )
        roster = _recv_until(socket, "ROOM_ROSTER")
        assert roster["payload"]["members"][0]["role"] == "member"
        denied = _recv_until(socket, "ERROR")
        assert denied["requestId"] == "stale-leader"
        assert denied["payload"]["code"] == "FORBIDDEN"

        removed = client.delete(
            f"/api/groups/{group_id}/members/{leader['user']['id']}",
            headers=auth(owner["accessToken"]),
        )
        assert removed.status_code == 204
        # Revocation is pushed before waiting for the participant's next READY/PING.
        with pytest.raises(WebSocketDisconnect) as closed:
            socket.receive_json()
        assert closed.value.code == 4403
        with client.websocket_connect(f"/ws/rooms/{room_id}") as retry:
            retry.send_json(
                {"type": "JOIN_ROOM", "payload": {"roomId": room_id, "accessToken": leader["accessToken"]}}
            )
            assert retry.receive_json()["payload"]["code"] == "MEMBERSHIP_ENDED"
            with pytest.raises(WebSocketDisconnect) as again:
                retry.send_json({"type": message_type, "requestId": "removed-member", "payload": payload})
                retry.receive_json()
            assert again.value.code == 4403


def test_versioned_commands_expiry_and_creation_retry(client: TestClient, ensemble: dict[str, Any]) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    token = ensemble["leader"]["accessToken"]
    headers = auth(token)
    assert client.put(
        f"/api/repertoire/{repertoire_id}/tempomap",
        headers=headers,
        json={"expectedRevision": 0, "data": tempo_map(repertoire_id)},
    ).is_success
    body = {
        "repertoireId": repertoire_id,
        "requestId": "e2b568ed-fdae-48db-90e1-1af9c8a37ba9",
        "tempoMapRevision": 1,
    }
    room_id = client.post("/api/rooms", headers=headers, json=body).json()["roomId"]
    assert client.post("/api/rooms", headers=headers, json=body).json()["roomId"] == room_id
    sessions = f"/api/repertoire/{repertoire_id}/practice-sessions"
    assert len(client.get(sessions, headers=headers).json()) == 1
    url = f"/ws/rooms/{room_id}"
    with client.websocket_connect(url) as lead, client.websocket_connect(url) as owner:
        assert _join(lead, room_id, token)["payload"]["version"] == 0
        _join(owner, room_id, ensemble["owner"]["accessToken"])
        start = {
            "type": "CMD_START",
            "requestId": "run",
            "payload": {"measure": 1, "expectedVersion": 0, "durationMs": 15000, "countIn": False},
        }
        lead.send_json(start)
        running = _recv_until(lead, "TRANSPORT")
        assert running["requestId"] == "run"
        assert running["payload"]["version"] == 1
        assert running["payload"]["countIn"] is False
        assert running["payload"]["expectedEndNs"] > running["payload"]["serverStartTimeNs"]
        assert _recv_until(owner, "TRANSPORT")["payload"] == running["payload"]
        owner.send_json(dict(start, requestId="other-leader"))
        assert _recv_until(owner, "ERROR")["payload"]["code"] == "STALE_TRANSPORT"
        assert _recv_until(owner, "TRANSPORT")["payload"]["version"] == 1
        lead.send_json(
            {
                "type": "CMD_SEEK",
                "requestId": "seek",
                "payload": {"measure": 2, "expectedVersion": 1, "durationMs": 5000},
            }
        )
        assert _recv_until(lead, "TRANSPORT")["payload"]["version"] == 2
        owner.send_json({"type": "CMD_STOP", "requestId": "delayed", "payload": {"expectedVersion": 1}})
        rejected = _recv_until(owner, "ERROR")
        assert (rejected["requestId"], rejected["payload"]["code"]) == ("delayed", "STALE_TRANSPORT")
        assert _recv_until(owner, "TRANSPORT")["payload"]["version"] == 2
        lead.send_json({"type": "READY", "requestId": "ready-confirm", "payload": {"ready": True}})
        assert _recv_until(lead, "ROOM_ROSTER")["requestId"] == "ready-confirm"
        room = client.app.state.rooms.rooms[room_id]
        room.expected_end_ns = time.time_ns() - 1
        owner.send_json({"type": "PING", "payload": {"t0": 42}})
        completed = _recv_until(owner, "TRANSPORT")
        assert (completed["payload"]["version"], completed["payload"]["status"]) == (3, "stopped")
        assert client.get(sessions, headers=headers).json()[0]["status"] == "stopped"


def test_failed_timeline_never_leaves_an_open_session(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    item = ensemble["repertoire"]["id"]
    headers = auth(ensemble["leader"]["accessToken"])
    assert client.put(
        f"/api/repertoire/{item}/tempomap",
        headers=headers,
        json={"expectedRevision": 0, "data": tempo_map(item)},
    ).is_success

    def invalid_route(_: Any) -> None:
        raise ValueError("oversize route")

    monkeypatch.setattr("app.rooms.tempo_map_anchors", invalid_route)
    assert client.post("/api/rooms", headers=headers, json={"repertoireId": item}).status_code == 422
    assert client.get(f"/api/repertoire/{item}/practice-sessions", headers=headers).json() == []
