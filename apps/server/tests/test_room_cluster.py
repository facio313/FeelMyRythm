"""Room regressions against two independent uvicorn runtimes and a private Redis namespace."""

from __future__ import annotations

import asyncio
import json
import os
import socket
import time
import uuid
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass
from threading import Barrier, Event, Thread
from typing import Any

import httpx
import pytest
import redis
import uvicorn
from fastapi.testclient import TestClient
from sqlalchemy import event, select
from sqlalchemy.exc import OperationalError
from websockets.exceptions import ConnectionClosed
from websockets.sync.client import ClientConnection, connect

from app.config import Settings
from app.main import create_app
from app.models import PracticeSession, TempoMapRevision
from app.rooms import RoomManager

from .conftest import FakeMailSender, auth, ensemble, tempo_map
from .test_postgres_migration import _create_legacy_database, _drop_temporary_database


@dataclass
class Instance:
    http: httpx.Client
    rooms: RoomManager
    address: str

    def open(self, token: str, song: str, **options: Any) -> dict[str, Any]:
        response = self.http.post("/api/rooms", headers=auth(token), json={"repertoireId": song, **options})
        assert response.status_code == 201
        return response.json()

    def examine_expiry(self) -> None:
        loop = self.rooms._cleanup_task.get_loop()
        asyncio.run_coroutine_threadsafe(self.rooms.expire_rooms(), loop).result(timeout=5)

    def connect(self, room_id: str) -> ClientConnection:
        return connect(f"ws://{self.address}/ws/rooms/{room_id}", proxy=None, open_timeout=5, close_timeout=2)


@contextmanager
def running(cfg: Settings) -> Iterator[Instance]:
    app = create_app(cfg, mail_sender=FakeMailSender())
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        address = f"127.0.0.1:{sock.getsockname()[1]}"
        server = uvicorn.Server(
            uvicorn.Config(
                app,
                access_log=False,
                log_level="error",
                loop="asyncio",
                ws="websockets-sansio",
                timeout_graceful_shutdown=3,
            )
        )
        thread = Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 12
            while not server.started:
                assert thread.is_alive() and time.monotonic() < deadline
                time.sleep(0.01)
            with httpx.Client(base_url="http://" + address, trust_env=False, timeout=10) as http:
                yield Instance(http, app.state.rooms, address)
        finally:
            server.should_exit = True
            thread.join(timeout=8)
            assert not thread.is_alive()


@pytest.fixture
def cluster(settings: Settings) -> Iterator[tuple[Settings, dict[str, Any]]]:
    redis_url = os.environ.get("FMR_REDIS_TEST_URL")
    if not redis_url:
        pytest.skip("FMR_REDIS_TEST_URL is required for room cluster tests")
    prefix = "fmr-rehearsal-" + uuid.uuid4().hex
    pg = os.environ.get("FMR_POSTGRES_TEST_URL")
    isolated, name = _create_legacy_database(pg) if pg else (settings.database_url, None)
    cfg = settings.model_copy(
        update={
            "database_url": isolated,
            "redis_url": redis_url,
            "redis_key_prefix": prefix,
            "room_lock_wait_seconds": 0.2,
            "room_ttl_seconds": 120,
            "room_lead_time_ms": 500,
        }
    )
    try:
        with TestClient(create_app(cfg, mail_sender=FakeMailSender())) as client:
            band = ensemble.__wrapped__(client)
            song = band["repertoire"]["id"]
            saved = client.put(
                f"/api/repertoire/{song}/tempomap",
                headers=auth(band["leader"]["accessToken"]),
                json={"expectedRevision": 0, "data": tempo_map(song)},
            )
            assert saved.status_code == 200
        yield cfg, band
    finally:
        if name and pg:
            _drop_temporary_database(pg, name)
        with redis.Redis.from_url(redis_url) as store:
            keys = list(store.scan_iter(match=prefix + ":*"))
            if keys:
                store.delete(*keys)


def send(ws: ClientConnection, kind: str, tag: str, **payload: Any) -> None:
    ws.send(json.dumps({"type": kind, "requestId": tag, "payload": payload}))


def receive(ws: ClientConnection, kind: str, tag: str | None = None) -> dict[str, Any]:
    for _ in range(40):
        frame = json.loads(ws.recv(timeout=5))
        if frame["type"] == kind and (tag is None or frame["requestId"] == tag):
            return frame["payload"]
        if frame["type"] == "ERROR":
            pytest.fail("Room rejected a request: " + frame["payload"]["code"])
    raise AssertionError(f"No {kind} for {tag}")


def join(
    ws: ClientConnection, room: str, token: str, **params: Any
) -> tuple[str, dict[str, Any], dict[str, Any]]:
    send(ws, "JOIN_ROOM", "enter", roomId=room, accessToken=token, **params)
    current = receive(ws, "JOINED", "enter")["resumeId"]
    return current, receive(ws, "TRANSPORT"), receive(ws, "ROOM_ROSTER")


def person(snapshot: dict[str, Any], uid: str) -> dict[str, Any]:
    return next(p for p in snapshot["members"] if p["userId"] == uid)


def start(ws: ClientConnection, tag: str, version: int, measure: int, **extras: Any) -> None:
    send(ws, "CMD_START", tag, expectedVersion=version, measure=measure, **{"pass": 1}, **extras)


def test_remote_leaders_race_reordered_commands_and_deadline_after_disconnect(cluster):
    cfg, band = cluster
    lead, owner, member = (band[role]["accessToken"] for role in ("leader", "owner", "member"))
    song = band["repertoire"]["id"]
    with running(cfg) as one, running(cfg) as two:
        room = one.open(lead, song)["roomId"]
        with one.connect(room) as left, two.connect(room) as right, two.connect(room) as listener:
            join(left, room, lead)
            join(right, room, owner)
            join(listener, room, member)
            barrier = Barrier(2, timeout=4)

            def race(ws, index):
                barrier.wait()
                start(ws, "run" + str(index), 0, index, countIn=False)

            with ThreadPoolExecutor(max_workers=2) as pool:
                tasks = [pool.submit(race, ws, i) for i, ws in enumerate((left, right), 1)]
                for task in tasks:
                    task.result(timeout=5)
            first = receive(listener, "TRANSPORT")
            winner = first["anchor"]["measure"]
            assert first["version"] == 1 and first["countIn"] is False
            tag = "run" + str(winner)
            accepted, denied = (left, right) if winner == 1 else (right, left)
            assert receive(accepted, "TRANSPORT", tag)["version"] == 1
            assert receive(denied, "ERROR", "run" + str(3 - winner))["code"] == "STALE_TRANSPORT"
            assert receive(denied, "TRANSPORT")["serverStartTimeNs"] == first["serverStartTimeNs"]
            start(accepted, tag, 0, winner, countIn=False)
            assert receive(accepted, "ERROR", tag)["code"] == "STALE_TRANSPORT"
            assert receive(accepted, "TRANSPORT")["version"] == 1
            send(accepted, "CMD_STOP", "stop", expectedVersion=1)
            assert receive(listener, "TRANSPORT")["version"] == 2
            start(denied, "next", 2, 3, countIn=True, durationMs=600)
            fresh = receive(listener, "TRANSPORT")
            assert fresh["version"] == 3 and fresh["countIn"] is True
            send(accepted, "CMD_STOP", "retired", expectedVersion=1)
            assert receive(accepted, "ERROR", "retired")["code"] == "STALE_TRANSPORT"
            assert receive(accepted, "TRANSPORT")["serverStartTimeNs"] == fresh["serverStartTimeNs"]
            left.close()
            right.close()
            assert receive(listener, "TRANSPORT")["status"] == "stopped"
            with one.connect(room) as returned:
                _, state, _ = join(returned, room, lead)
                assert state["version"] == 4 and state["status"] == "stopped"
                start(returned, "last", 4, 5)
                assert receive(listener, "TRANSPORT")["version"] == 5


def test_roster_order_demotion_and_expulsion_cross_instance(cluster):
    cfg, band = cluster
    lead, owner = (band[role]["accessToken"] for role in ("leader", "owner"))
    uid = band["leader"]["user"]["id"]
    path = "/api/groups/" + band["group"]["id"] + "/members/" + uid
    with running(cfg) as one, running(cfg) as two:
        room = one.open(lead, band["repertoire"]["id"])["roomId"]
        with one.connect(room) as observer, two.connect(room) as player:
            join(observer, room, owner)
            _, _, initial = join(player, room, lead)
            before = receive(observer, "ROOM_ROSTER")
            assert initial["version"] == before["version"]
            for role in ("member", "leader", "member"):
                changed_role = one.http.patch(path, headers=auth(owner), json={"role": role})
                assert changed_role.status_code == 200
                remote = receive(observer, "ROOM_ROSTER")
                local = receive(player, "ROOM_ROSTER")
                assert person(remote, uid)["role"] == person(local, uid)["role"] == role
                assert remote["version"] == local["version"] > before["version"]
                before = remote
            revoked = one.http.delete(path, headers=auth(owner))
            assert revoked.status_code == 204
            assert all(p["userId"] != uid for p in receive(observer, "ROOM_ROSTER")["members"])
            with pytest.raises(ConnectionClosed) as closed:
                player.recv(timeout=4)
            assert closed.value.rcvd.code == 4403


def test_output_route_change_reaches_another_server_without_replacing_the_socket(cluster):
    cfg, band = cluster
    lead, member = (band[role]["accessToken"] for role in ("leader", "member"))
    uid = band["member"]["user"]["id"]
    with running(cfg) as one, running(cfg) as two:
        room = one.open(lead, band["repertoire"]["id"])["roomId"]
        with one.connect(room) as observer, two.connect(room) as player:
            join(observer, room, lead)
            send(
                player,
                "JOIN_ROOM",
                "enter",
                roomId=room,
                accessToken=member,
                bluetooth=True,
                locallyCalibrated=True,
            )
            joined = receive(player, "JOINED", "enter")
            assert joined["outputReports"] is True
            receive(player, "TRANSPORT")
            receive(player, "ROOM_ROSTER")
            initial = person(receive(observer, "ROOM_ROSTER"), uid)
            assert initial["bluetooth"] and initial["calibrated"]
            for extra, wireless, calibrated in (
                ({}, True, True),
                ({"bluetooth": False, "locallyCalibrated": False}, False, False),
                ({"bluetooth": False, "locallyCalibrated": True}, False, True),
            ):
                send(player, "REPORT_RTT", "route", rttMs=15, **extra)
                for ws in (player, observer):
                    current = person(receive(ws, "ROOM_ROSTER"), uid)
                    assert current["bluetooth"] is wireless
                    assert current["calibrated"] is calibrated
                assert two.rooms.rooms[room].participants[uid].connection_id == joined["resumeId"]


def test_failed_ready_is_not_reapplied_by_clock_or_rejoin(cluster):
    cfg, band = cluster
    token = band["leader"]["accessToken"]
    uid = band["leader"]["user"]["id"]
    with running(cfg) as one, running(cfg) as two:
        room = one.open(token, band["repertoire"]["id"])["roomId"]
        redis_backend = one.rooms.redis
        with one.connect(room) as player:
            current, _, _ = join(player, room, token)
            for old in (False, True):
                send(player, "READY", "ok", ready=old)
                assert person(receive(player, "ROOM_ROSTER", "ok"), uid)["ready"] is old
                lock = redis_backend._lock_key(room)
                with redis_backend.sync.lock(lock, timeout=3, blocking_timeout=2):
                    send(player, "READY", "denied", ready=not old)
                    assert receive(player, "ERROR", "denied")["code"] == "ROOM_BUSY"
                send(player, "PING", "clock", t0=1)
                receive(player, "PONG", "clock")
                assert redis_backend.roster(room)[0]["ready"] is old
        with two.connect(room) as newer:
            _, _, roster = join(newer, room, token, resumeId=current)
            assert person(roster, uid)["ready"] is False


def test_reordered_roster_lost_role_notification_and_empty_group(cluster, monkeypatch):
    cfg, band = cluster
    lead, owner = (band[role]["accessToken"] for role in ("leader", "owner"))
    uid = band["leader"]["user"]["id"]
    path = "/api/groups/" + band["group"]["id"] + "/members/" + uid
    with running(cfg) as one, running(cfg) as two:
        room = one.open(lead, band["repertoire"]["id"])["roomId"]
        redis_backend = two.rooms.redis
        saved_publish = redis_backend.publish
        held = []

        async def delay(room_id, kind, payload):
            if kind == "roster":
                held.append(payload)
                return
            await saved_publish(room_id, kind, payload)

        async def no_notification(*args, **kwargs):
            pass

        with one.connect(room) as observer, two.connect(room) as player:
            join(observer, room, owner)
            join(player, room, lead)
            receive(observer, "ROOM_ROSTER")
            with monkeypatch.context() as changed:
                changed.setattr(redis_backend, "publish", delay)
                send(player, "READY", "first", ready=True)
                first = receive(player, "ROOM_ROSTER", "first")
            send(player, "READY", "second", ready=False)
            second = receive(player, "ROOM_ROSTER", "second")
            assert first["version"] < second["version"]
            assert receive(observer, "ROOM_ROSTER")["version"] == second["version"]
            # A delayed event and a pre-upgrade event must both leave the current roster intact.
            raw = {
                "roomId": room,
                "sourceInstanceId": two.rooms.instance_id,
                "kind": "roster",
                "payload": held[0],
            }
            channel = redis_backend._events_channel()
            redis_backend.sync.publish(channel, json.dumps(raw))
            raw["payload"]["message"].pop("version")
            redis_backend.sync.publish(channel, json.dumps(raw))
            current = receive(observer, "ROOM_ROSTER")
            assert current["version"] > second["version"]
            assert person(current, uid)["ready"] is False
            # Test role changes where only PING is received, without an RTT report or a push.
            monkeypatch.setattr(one.rooms, "membership_changed", no_notification)
            for role in ("member", "leader"):
                changed_role = one.http.patch(path, headers=auth(owner), json={"role": role})
                assert changed_role.status_code == 200
                send(player, "PING", "poll", t0=123)
                assert person(receive(observer, "ROOM_ROSTER"), uid)["role"] == role
                assert person(receive(player, "ROOM_ROSTER"), uid)["role"] == role
                receive(player, "PONG", "poll")
                receive(player, "TRANSPORT")
        with two.connect(room) as again:
            _, _, restored = join(again, room, lead)
            assert restored["version"] > current["version"]
            assert [p["userId"] for p in restored["members"]] == [uid]


def test_slow_recipient_does_not_delay_the_next_command_or_remove_replacement(cluster, monkeypatch):
    cfg, band = cluster
    lead, owner, member = (band[role]["accessToken"] for role in ("leader", "owner", "member"))
    uid = band["member"]["user"]["id"]
    with running(cfg) as one, running(cfg) as two:
        room = one.open(lead, band["repertoire"]["id"])["roomId"]
        with one.connect(room) as leader, two.connect(room) as other, one.connect(room) as slow:
            join(leader, room, lead)
            join(other, room, owner)
            resume, _, _ = join(slow, room, member)
            old = one.rooms.rooms[room].participants[uid].websocket
            original = one.rooms.send
            stalled, released, finished = Event(), Event(), Event()

            async def hold(ws, kind, payload, request_id=None):
                if ws is old and kind == "TRANSPORT":
                    stalled.set()
                    try:
                        await asyncio.to_thread(released.wait, 3)
                        raise RuntimeError("old connection closed")
                    finally:
                        finished.set()
                await original(ws, kind, payload, request_id)

            monkeypatch.setattr(one.rooms, "send", hold)
            try:
                start(leader, "go", 0, 1)
                assert stalled.wait(timeout=3)
                assert receive(leader, "TRANSPORT", "go")["version"] == 1
                assert receive(other, "TRANSPORT", "go")["version"] == 1
                send(leader, "CMD_STOP", "halt", expectedVersion=1)
                assert receive(other, "TRANSPORT", "halt")["version"] == 2
                assert receive(leader, "TRANSPORT", "halt")["version"] == 2
                assert not finished.is_set()
                with one.connect(room) as replacement:
                    _, state, roster = join(replacement, room, member)
                    assert state["version"] == 2 and person(roster, uid)
                    released.set()
                    assert finished.wait(timeout=2)
                    start(other, "again", 2, 3)
                    assert receive(replacement, "TRANSPORT", "again")["version"] == 3
                    send(other, "CMD_STOP", "end", expectedVersion=3)
                    assert receive(replacement, "TRANSPORT", "end")["version"] == 4
                    # Neither a missed replacement notice nor two absent presence
                    # heartbeats entitles the older connection to take over.
                    assert one.rooms.redis.sync.delete(one.rooms.redis._participant_key(room, uid)) == 1
                    for candidate in (one, two):
                        with candidate.connect(room) as late:
                            send(
                                late, "JOIN_ROOM", "recover", roomId=room, accessToken=member, resumeId=resume
                            )
                            with pytest.raises(ConnectionClosed) as closed:
                                late.recv(timeout=4)
                            assert closed.value.rcvd.code == 4000
                    send(replacement, "PING", "live", t0=3)
                    receive(replacement, "PONG", "live")
                    receive(replacement, "TRANSPORT")
                    with two.connect(room) as explicit:
                        join(explicit, room, member)
                        with pytest.raises(ConnectionClosed) as switched:
                            replacement.recv(timeout=4)
                        assert switched.value.rcvd.code == 4000
            finally:
                released.set()


def test_local_restart_closes_only_abandoned_sessions(client, ensemble):
    lead = ensemble["leader"]["accessToken"]
    song = ensemble["repertoire"]["id"]
    path = f"/api/repertoire/{song}/tempomap"
    added = client.put(path, headers=auth(lead), json={"expectedRevision": 0, "data": tempo_map(song)})
    assert added.is_success
    first = client.post("/api/rooms", headers=auth(lead), json={"repertoireId": song}).json()
    app = client.app
    # A simultaneous local runtime owns none of the first runtime's rooms.
    with TestClient(create_app(app.state.settings, mail_sender=FakeMailSender())) as unrelated:
        assert not unrelated.app.state.rooms.rooms
    with app.state.database.session_factory() as db:
        assert (
            db.scalar(select(PracticeSession).where(PracticeSession.room_id == first["roomId"])).ended_at
            is None
        )
    client.portal.call(app.state.rooms.stop)
    with app.state.database.session_factory() as db:
        old = db.scalar(select(PracticeSession).where(PracticeSession.room_id == first["roomId"]))
        assert old.ended_at is not None
        old_ended_at = old.ended_at
    client.portal.call(app.state.rooms.start)
    another = client.post("/api/rooms", headers=auth(lead), json={"repertoireId": song}).json()
    # Simulate loss of the volatile room table before graceful shutdown can enumerate it.
    app.state.rooms.rooms.clear()
    client.portal.call(app.state.rooms.stop)
    client.portal.call(app.state.rooms.start)
    with app.state.database.session_factory() as db:
        assert db.scalar(select(PracticeSession).where(PracticeSession.room_id == another["roomId"])).ended_at
        assert (
            db.scalar(select(PracticeSession).where(PracticeSession.room_id == first["roomId"])).ended_at
            == old_ended_at
        )


def test_recovered_transport_after_between_store_failure_and_delayed_poll(cluster, monkeypatch):
    cfg, band = cluster
    lead, member = (band[role]["accessToken"] for role in ("leader", "member"))
    with running(cfg) as first, running(cfg) as second:
        room = first.open(lead, band["repertoire"]["id"])["roomId"]
        backend = first.rooms.redis
        original = backend.save_room
        fail_versions = {1, 3}

        def save(room_id, state):
            if state["version"] in fail_versions:
                fail_versions.remove(state["version"])
                raise redis.ConnectionError("unavailable after database commit")
            return original(room_id, state)

        monkeypatch.setattr(backend, "save_room", save)
        with first.connect(room) as player, second.connect(room) as observer:
            join(player, room, lead)
            join(observer, room, member)
            for index, count_in in enumerate((False, True)):
                start(player, "start", index * 2, index + 2, countIn=count_in)
                local = receive(player, "TRANSPORT", "start")
                remote = receive(observer, "TRANSPORT", "start")
                assert local == remote and local["countIn"] is count_in and local["version"] == index * 2 + 1
                assert backend.load_room(room)["version"] == index * 2
                send(observer, "PING", "recover", t0=123)
                receive(observer, "PONG", "recover")
                restored = receive(observer, "TRANSPORT")
                for key in ("version", "countIn", "anchor", "serverStartTimeNs"):
                    assert restored[key] == local[key]
                assert backend.load_room(room)["countIn"] is count_in
                if not index:
                    send(player, "CMD_STOP", "first-halt", expectedVersion=1)
                    assert receive(observer, "TRANSPORT", "first-halt")["version"] == 2
                    assert receive(player, "TRANSPORT", "first-halt")["version"] == 2
            assert not fail_versions

            # Hold the old clock response across a stop and another start on server one.
            held, release = Event(), Event()
            original_send = second.rooms.send

            async def delayed(ws, kind, payload, request_id=None):
                if kind == "TRANSPORT" and request_id is None and payload["version"] == 3:
                    held.set()
                    await asyncio.to_thread(release.wait, 3)
                return await original_send(ws, kind, payload, request_id)

            monkeypatch.setattr(second.rooms, "send", delayed)
            try:
                send(observer, "PING", "crossing", t0=124)
                assert held.wait(timeout=4)
                send(player, "CMD_STOP", "cross-stop", expectedVersion=3)
                assert receive(player, "TRANSPORT", "cross-stop")["version"] == 4
                start(player, "last", 4, 8, countIn=False)
                final = receive(player, "TRANSPORT", "last")
                assert final["version"] == 5
            finally:
                release.set()
            send(observer, "PING", "confirm", t0=125)
            receive(observer, "PONG", "confirm")
            assert receive(observer, "TRANSPORT")["version"] == 5
            persisted = backend.load_room(room)
            assert persisted["version"] == 5 and persisted["serverStartTimeNs"] == final["serverStartTimeNs"]
            assert persisted["anchorMeasure"] == 8 and persisted["countIn"] is False
    with running(cfg) as restarted, restarted.connect(room) as observer:
        _, restored, _ = join(observer, room, member)
        assert restored["version"] == 5 and restored["countIn"] is False
        assert (
            restored["anchor"]["measure"] == 8 and restored["serverStartTimeNs"] == final["serverStartTimeNs"]
        )


@pytest.mark.parametrize("failure", ["publish", "receiver"])
def test_failed_transport_notification_recovers_by_ping_and_next_push(cluster, monkeypatch, failure):
    cfg, band = cluster
    lead, member = (band[role]["accessToken"] for role in ("leader", "member"))
    with running(cfg) as one, running(cfg) as two:
        room = one.open(lead, band["repertoire"]["id"])["roomId"]
        with one.connect(room) as leader, two.connect(room) as observer:
            join(leader, room, lead)
            join(observer, room, member)
            attempted = Event()
            publish = one.rooms.redis.publish
            read = two.rooms._load_persisted_transport

            async def fail_publish(room_id, kind, payload):
                if kind == "transport" and not attempted.is_set():
                    attempted.set()
                    raise redis.ConnectionError("simulated interrupted notification")
                return await publish(room_id, kind, payload)

            def fail_read(active):
                if not attempted.is_set():
                    attempted.set()
                    raise OperationalError("SELECT", None, OSError("interrupted read"))
                return read(active)

            if failure == "publish":
                monkeypatch.setattr(one.rooms.redis, "publish", fail_publish)
            else:
                monkeypatch.setattr(two.rooms, "_load_persisted_transport", fail_read)
            start(leader, "run", 0, 3, countIn=False)
            assert attempted.wait(timeout=4)
            first = receive(leader, "TRANSPORT", "run")
            assert first["version"] == 1
            send(observer, "PING", "resync", t0=4)
            receive(observer, "PONG", "resync")
            recovered = receive(observer, "TRANSPORT")
            assert recovered["serverStartTimeNs"] == first["serverStartTimeNs"]
            assert recovered["version"] == 1 and recovered["countIn"] is False
            send(leader, "CMD_STOP", "finish", expectedVersion=1)
            assert receive(leader, "TRANSPORT", "finish")["version"] == 2
            # A transient delivery/read error cannot disable future notifications.
            assert receive(observer, "TRANSPORT", "finish")["version"] == 2


def test_slow_database_check_does_not_block_a_different_room(cluster):
    cfg, band = cluster
    lead, member = (band[role]["accessToken"] for role in ("leader", "member"))
    song = band["repertoire"]["id"]
    entered, release, done = Event(), Event(), Event()

    def stall(_conn, _cursor, statement, *_):
        if "SELECT group_members.role" in statement and not entered.is_set():
            entered.set()
            release.wait(timeout=3)
            done.set()

    with running(cfg) as server:
        a, b = server.open(lead, song)["roomId"], server.open(lead, song)["roomId"]
        with server.connect(a) as first, server.connect(b) as second:
            join(first, a, lead)
            join(second, b, member)
            engine = server.rooms.database.engine
            event.listen(engine, "before_cursor_execute", stall)
            try:
                send(first, "PING", "blocked", t0=1)
                assert entered.wait(timeout=5)
                send(second, "PING", "free", t0=2)
                assert receive(second, "PONG", "free")["t0"] == 2
                assert not done.is_set()
                release.set()
                assert receive(first, "PONG", "blocked")["t0"] == 1
            finally:
                release.set()
                # The engine is unique to this test; do not remove a listener
                # from the collection while SQLAlchemy is still invoking it.


def test_room_creation_current_and_historical_retries_and_concurrent_registration(cluster, monkeypatch):
    cfg, band = cluster
    lead = band["leader"]["accessToken"]
    song = band["repertoire"]["id"]
    with running(cfg) as one, running(cfg) as two:
        updated = one.http.put(
            f"/api/repertoire/{song}/tempomap",
            headers=auth(lead),
            json={"expectedRevision": 1, "data": tempo_map(song, 1, 41)},
        )
        assert updated.status_code == 200
        for version in (2, 1):
            request = str(uuid.uuid4())
            first = one.open(lead, song, requestId=request, tempoMapRevision=version)
            again = two.open(lead, song, requestId=request, tempoMapRevision=version)
            assert again["roomId"] == first["roomId"] and again["tempoMapRevision"] == version
            assert (
                again["roomId"]
                != two.open(lead, song, requestId=str(uuid.uuid4()), tempoMapRevision=version)["roomId"]
            )
        entered, started, release = Event(), Event(), Event()
        original = one.rooms.redis.save_room

        def delay(room_id, state):
            entered.set()
            release.wait(timeout=3)
            original(room_id, state)

        def inserting(_conn, _cursor, statement, *_):
            if statement.startswith("INSERT INTO practice_sessions"):
                started.set()

        monkeypatch.setattr(one.rooms.redis, "save_room", delay)
        event.listen(two.rooms.database.engine, "before_cursor_execute", inserting)
        request = str(uuid.uuid4())
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(one.open, lead, song, requestId=request)
            try:
                assert entered.wait(timeout=4)
                again = pool.submit(two.open, lead, song, requestId=request)
                assert started.wait(timeout=4)
                # The second caller has reached the database before the first Redis write.
                with pytest.raises(TimeoutError):
                    again.result(timeout=0.15)
            finally:
                release.set()
            assert first.result()["roomId"] == again.result()["roomId"]
        with one.rooms.database.session_factory() as db:
            rows = db.scalars(select(PracticeSession).where(PracticeSession.ended_at.is_(None))).all()
            assert len(rows) == 5


def test_real_timeline_limit_failed_redis_registration_and_expiry_retry(cluster, monkeypatch):
    cfg, band = cluster
    lead = band["leader"]["accessToken"]
    song = band["repertoire"]["id"]
    with running(cfg) as one, running(cfg) as two:
        data = tempo_map(song, 1, 12501)
        data["sections"][0]["timeSignature"]["num"] = 1
        data["jumps"] = [{"type": "repeat", "startMeasure": 1, "endMeasure": 12501, "times": 8}]
        path = f"/api/repertoire/{song}/tempomap"
        rejected = one.http.put(path, headers=auth(lead), json={"expectedRevision": 1, "data": data})
        assert rejected.status_code == 422
        # Simulate a historical row written before the input guard, then recover it.
        with one.rooms.database.session_factory() as db:
            old = db.scalar(select(TempoMapRevision).where(TempoMapRevision.repertoire_id == song))
            original = old.data
            old.data = data
            db.commit()
        rejected = one.http.post("/api/rooms", headers=auth(lead), json={"repertoireId": song})
        assert rejected.status_code == 422
        with one.rooms.database.session_factory() as db:
            assert db.scalar(select(PracticeSession)) is None
            old = db.scalar(select(TempoMapRevision).where(TempoMapRevision.repertoire_id == song))
            old.data = original
            db.commit()
        data["totalMeasures"] = 12500
        data["sections"][0]["endMeasure"] = 12500
        data["jumps"][0]["endMeasure"] = 12500
        saved = one.http.put(path, headers=auth(lead), json={"expectedRevision": 1, "data": data})
        assert saved.status_code == 200
        room = one.open(lead, song)["roomId"]
        assert len(one.rooms.rooms[room].valid_anchors) == 100000
        with monkeypatch.context() as patch:

            def unavailable(*_):
                raise redis.ConnectionError("simulated room registration failure")

            patch.setattr(two.rooms.redis, "save_room", unavailable)
            failed = two.http.post(
                "/api/rooms", headers=auth(lead), json={"repertoireId": song, "tempoMapRevision": 1}
            )
            assert failed.status_code == 503
        with one.rooms.database.session_factory() as db:
            assert [
                s.room_id
                for s in db.scalars(select(PracticeSession).where(PracticeSession.ended_at.is_(None)))
            ] == [room]
        abandoned = one.open(lead, song, tempoMapRevision=1)["roomId"]
        backend = one.rooms.redis
        state = backend.load_room(abandoned)
        state["expiresAtNs"] = time.time_ns() - 1
        backend.save_room(abandoned, state)
        with monkeypatch.context() as patch:

            def reject(*_):
                raise OSError("simulated expiry write failure")

            patch.setattr(two.rooms, "_persist_ended_session", reject)
            with pytest.raises(OSError):
                two.examine_expiry()
        assert backend.indexed_session(abandoned) == state["sessionId"]
        with one.rooms.database.session_factory() as db:
            assert db.get(PracticeSession, state["sessionId"]).ended_at is None
    with running(cfg) as recovered:
        recovered.examine_expiry()
        assert recovered.rooms.redis.indexed_session(abandoned) is None
        with recovered.rooms.database.session_factory() as db:
            assert db.get(PracticeSession, state["sessionId"]).ended_at is not None
        survivor = recovered.http.get("/api/rooms/" + room, headers=auth(lead))
        assert survivor.status_code == 200
