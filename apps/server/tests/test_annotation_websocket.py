from __future__ import annotations

import asyncio
from typing import Any

import pytest
from fastapi import WebSocket
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession

from app import annotation_sync

from .conftest import auth


def _text_annotation(text: str, measure_number: int = 1) -> dict[str, Any]:
    return {
        "kind": "text",
        "page": 1,
        "measureNumber": measure_number,
        "payload": {
            "x": 0.4,
            "y": 0.3,
            "text": text,
            "anchorType": "measure",
        },
    }


def _uploaded_score(client: TestClient, ensemble: dict[str, Any]) -> dict[str, Any]:
    repertoire_id = ensemble["repertoire"]["id"]
    headers = auth(ensemble["leader"]["accessToken"])
    payload = b"%PDF-1.7\nannotation-sync"
    presign = client.post(
        f"/api/repertoire/{repertoire_id}/scores/presign",
        headers=headers,
        json={
            "filename": "annotation-part.pdf",
            "contentType": "application/pdf",
            "sizeBytes": len(payload),
            "kind": "part",
            "instrument": "violin",
        },
    )
    assert presign.status_code == 201, presign.text
    target = presign.json()
    assert client.put(target["uploadUrl"], content=payload, headers=target["headers"]).status_code == 204
    completed = client.post(
        f"/api/scores/{target['scoreId']}/complete",
        headers=headers,
        json={"sizeBytes": len(payload)},
    )
    assert completed.status_code == 200, completed.text
    return completed.json()


def _join_annotations(
    socket: WebSocketTestSession,
    repertoire_id: str,
    access_token: str,
) -> list[dict[str, Any]]:
    socket.send_json(
        {
            "type": "JOIN_ANNOTATIONS",
            "requestId": "annotation-join",
            "payload": {
                "repertoireId": repertoire_id,
                "accessToken": access_token,
            },
        }
    )
    joined = socket.receive_json()
    assert joined["type"] == "ANNOTATION_JOINED"
    assert joined["requestId"] == "annotation-join"
    assert joined["payload"]["repertoireId"] == repertoire_id
    assert joined["payload"]["userId"]
    snapshot = socket.receive_json()
    assert snapshot["type"] == "ANNOTATION_SNAPSHOT"
    assert snapshot["payload"]["repertoireId"] == repertoire_id
    return snapshot["payload"]["annotations"]


def test_annotation_socket_snapshot_visibility_events_and_reconnect(
    client: TestClient,
    ensemble: dict[str, Any],
) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    score_id = _uploaded_score(client, ensemble)["id"]
    leader_token = ensemble["leader"]["accessToken"]
    member_token = ensemble["member"]["accessToken"]
    member_headers = auth(member_token)
    leader_headers = auth(leader_token)

    private_row = client.post(
        f"/api/scores/{score_id}/annotations",
        headers=member_headers,
        json={"scope": "private", "data": _text_annotation("private")},
    ).json()
    project_row = client.post(
        f"/api/scores/{score_id}/annotations",
        headers=member_headers,
        json={"scope": "project", "data": _text_annotation("shared")},
    ).json()

    path = f"/ws/repertoires/{repertoire_id}/annotations"
    with client.websocket_connect(path) as leader_ws:
        leader_snapshot = _join_annotations(leader_ws, repertoire_id, leader_token)
        assert [item["id"] for item in leader_snapshot] == [project_row["id"]]

        with client.websocket_connect(path) as member_ws:
            member_snapshot = _join_annotations(member_ws, repertoire_id, member_token)
            assert {item["id"] for item in member_snapshot} == {
                private_row["id"],
                project_row["id"],
            }

            created_private = client.post(
                f"/api/scores/{score_id}/annotations",
                headers=member_headers,
                json={"scope": "private", "data": _text_annotation("private live")},
            )
            assert created_private.status_code == 201
            member_private_event = member_ws.receive_json()
            assert member_private_event["type"] == "ANNOTATION_EVENT"
            assert member_private_event["payload"]["annotationId"] == created_private.json()["id"]

            created_project = client.post(
                f"/api/scores/{score_id}/annotations",
                headers=member_headers,
                json={"scope": "project", "data": _text_annotation("shared live")},
            )
            assert created_project.status_code == 201
            for socket in (leader_ws, member_ws):
                event = socket.receive_json()
                assert event["type"] == "ANNOTATION_EVENT"
                assert event["payload"]["operation"] == "upsert"
                assert event["payload"]["annotationId"] == created_project.json()["id"]
                assert event["payload"]["annotation"]["revision"] == 1

            updated = client.put(
                f"/api/annotations/{created_project.json()['id']}",
                headers=leader_headers,
                json={
                    "expectedRevision": 1,
                    "data": _text_annotation("leader update", 2),
                },
            )
            assert updated.status_code == 200
            for socket in (leader_ws, member_ws):
                event = socket.receive_json()
                assert event["payload"]["operation"] == "upsert"
                assert event["payload"]["revision"] == 2
                assert event["payload"]["annotation"]["data"]["payload"]["text"] == "leader update"

            deleted = client.delete(
                f"/api/annotations/{created_project.json()['id']}",
                headers=member_headers,
            )
            assert deleted.status_code == 204
            for socket in (leader_ws, member_ws):
                event = socket.receive_json()
                assert event["payload"] == {
                    "eventId": event["payload"]["eventId"],
                    "repertoireId": repertoire_id,
                    "operation": "delete",
                    "annotationId": created_project.json()["id"],
                    "revision": 2,
                    "scope": "project",
                    "authorId": ensemble["member"]["user"]["id"],
                    "annotation": None,
                }

            member_ws.send_json(
                {
                    "type": "ANNOTATION_PING",
                    "requestId": "keepalive",
                    "payload": {"nonce": "nonce-1"},
                }
            )
            assert member_ws.receive_json() == {
                "type": "ANNOTATION_PONG",
                "requestId": "keepalive",
                "payload": {"nonce": "nonce-1"},
            }

    missed = client.post(
        f"/api/scores/{score_id}/annotations",
        headers=member_headers,
        json={"scope": "project", "data": _text_annotation("created while disconnected")},
    )
    assert missed.status_code == 201
    with client.websocket_connect(path) as reconnected:
        recovered = _join_annotations(reconnected, repertoire_id, leader_token)
        recovered_ids = {item["id"] for item in recovered}
        assert missed.json()["id"] in recovered_ids
        assert created_project.json()["id"] not in recovered_ids


def test_annotation_socket_rejects_invalid_first_frame_and_nonmember(
    client: TestClient,
    ensemble: dict[str, Any],
) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    path = f"/ws/repertoires/{repertoire_id}/annotations"
    with client.websocket_connect(path) as invalid:
        invalid.send_json({"type": "ANNOTATION_PING", "payload": {"nonce": "too-soon"}})
        assert invalid.receive_json()["payload"]["code"] == "INVALID_MESSAGE"

    with client.websocket_connect(path) as outsider:
        outsider.send_json(
            {
                "type": "JOIN_ANNOTATIONS",
                "payload": {
                    "repertoireId": repertoire_id,
                    "accessToken": ensemble["outsider"]["accessToken"],
                },
            }
        )
        error = outsider.receive_json()
        assert error["type"] == "ERROR"
        assert error["payload"]["code"] == "FORBIDDEN"
        assert outsider.receive()["code"] == 4403

    with client.websocket_connect(path) as invalid_token:
        invalid_token.send_json(
            {
                "type": "JOIN_ANNOTATIONS",
                "payload": {"repertoireId": repertoire_id, "accessToken": "invalid-token"},
            }
        )
        assert invalid_token.receive_json()["payload"]["code"] == "UNAUTHORIZED"
        assert invalid_token.receive()["code"] == 4401


def test_failed_annotation_delivery_closes_peer_and_recovers_on_rejoin(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    path = f"/ws/repertoires/{repertoire_id}/annotations"
    score_id = _uploaded_score(client, ensemble)["id"]
    hub = client.app.state.annotation_sync
    send = hub.send

    async def disconnect_event(ws, message, payload, request_id=None):
        if message == "ANNOTATION_EVENT":
            raise TimeoutError("lost event")
        await send(ws, message, payload, request_id)

    monkeypatch.setattr(hub, "send", disconnect_event)
    with client.websocket_connect(path) as peer:
        _join_annotations(peer, repertoire_id, ensemble["member"]["accessToken"])
        response = client.post(
            f"/api/scores/{score_id}/annotations",
            headers=auth(ensemble["leader"]["accessToken"]),
            json={"scope": "project", "data": _text_annotation("retry")},
        )
        assert response.status_code == 201
        assert peer.receive()["code"] == 1011
    with client.websocket_connect(path) as rejoined:
        recovered = _join_annotations(rejoined, repertoire_id, ensemble["member"]["accessToken"])
        assert [row["id"] for row in recovered] == [response.json()["id"]]


def test_timed_out_event_recovers_modifications_and_withdrawals_on_the_next_snapshot(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    rid = ensemble["repertoire"]["id"]
    score = _uploaded_score(client, ensemble)["id"]
    author = auth(ensemble["leader"]["accessToken"])
    member = ensemble["member"]["accessToken"]
    path = f"/ws/repertoires/{rid}/annotations"

    def add(label: str) -> dict[str, Any]:
        result = client.post(
            f"/api/scores/{score}/annotations",
            headers=author,
            json={"scope": "project", "data": _text_annotation(label)},
        )
        assert result.status_code == 201
        row: dict[str, Any] = result.json()
        return row

    def replace(row: dict[str, Any], label: str, scope: str = "project") -> None:
        result = client.put(
            f"/api/annotations/{row['id']}",
            headers=author,
            json={"expectedRevision": row["revision"], "data": _text_annotation(label), "scope": scope},
        )
        assert result.status_code == 200

    changed = add("before")
    hidden = add("withdraw")
    deleted = add("remove")
    original = WebSocket.send_json
    timed_out = False

    async def delay_once(socket: WebSocket, data: Any, mode: str = "text") -> None:
        nonlocal timed_out
        if not timed_out and data["type"] == "ANNOTATION_EVENT":
            # Keep the transport open. The hub's own deadline must cancel this send and close it.
            timed_out = True
            await asyncio.Event().wait()
        await original(socket, data, mode)

    monkeypatch.setattr(annotation_sync, "SEND_TIMEOUT_SECONDS", 0.25)
    monkeypatch.setattr(WebSocket, "send_json", delay_once)
    with client.websocket_connect(path) as first:
        assert len(_join_annotations(first, rid, member)) == 3
        added = add("missed")
        assert first.receive()["code"] == 1011
    assert timed_out
    replace(changed, "current")
    replace(hidden, "private text", "private")
    assert (
        client.delete(
            f"/api/annotations/{deleted['id']}",
            headers=author,
            params={"expectedRevision": deleted["revision"]},
        ).status_code
        == 204
    )
    with client.websocket_connect(path) as second:
        rows = _join_annotations(second, rid, member)
        assert {row["id"]: (row["revision"], row["data"]["payload"]["text"]) for row in rows} == {
            added["id"]: (1, "missed"),
            changed["id"]: (2, "current"),
        }
        replace(added, "live again")
        event = second.receive_json()
        assert event["type"] == "ANNOTATION_EVENT"
        assert event["payload"]["annotationId"] == added["id"]
        assert event["payload"]["annotation"]["data"]["payload"]["text"] == "live again"


def _drain_events(ws: WebSocketTestSession) -> list[dict[str, Any]]:
    ws.send_json({"type": "ANNOTATION_PING", "payload": {"nonce": "drain"}})
    events = []
    while True:
        message = ws.receive_json()
        if message["type"] == "ANNOTATION_PONG":
            return events
        assert message["type"] == "ANNOTATION_EVENT", message
        events.append(message["payload"])


def test_scope_changes_revoke_the_public_copy_and_delayed_events_reread_visibility(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    from contextlib import ExitStack

    score_id = _uploaded_score(client, ensemble)["id"]
    repertoire = ensemble["repertoire"]["id"]
    path = f"/ws/repertoires/{repertoire}/annotations"
    author, leader = (auth(ensemble[role]["accessToken"]) for role in ("member", "leader"))
    hub = client.app.state.annotation_sync
    pending: list[tuple[str, str, str, int]] = []
    monkeypatch.setattr(hub, "publish", lambda *args: pending.append(args))
    row = client.post(
        f"/api/scores/{score_id}/annotations",
        headers=author,
        json={"scope": "project", "data": _text_annotation("initial public")},
    ).json()
    url = f"/api/annotations/{row['id']}"

    def join(stack: ExitStack, role: str):
        ws = stack.enter_context(client.websocket_connect(path))
        return ws, _join_annotations(ws, repertoire, ensemble[role]["accessToken"])

    def update(headers: dict[str, str], revision: int, text: str, **optional: str):
        return client.put(
            url,
            headers=headers,
            json={"expectedRevision": revision, "data": _text_annotation(text), **optional},
        )

    def deliver():
        assert client.portal is not None
        # Intentionally deliver the latest private/public change before all older committed hints.
        while pending:
            client.portal.call(hub._broadcast, *pending.pop())

    with ExitStack() as stack:
        own_ws, own_snapshot = join(stack, "member")
        other_ws, other_snapshot = join(stack, "leader")
        assert [a["id"] for a in own_snapshot] == [a["id"] for a in other_snapshot] == [row["id"]]
        assert update(leader, 1, "not allowed", scope="private").status_code == 403
        assert update(leader, 1, "leader edit").status_code == 200
        assert update(author, 2, "new private text", scope="private").status_code == 200
        assert update(author, 3, "second private text").status_code == 200
        for other in [
            leader,
            auth(ensemble["owner"]["accessToken"]),
            auth(ensemble["outsider"]["accessToken"]),
        ]:
            assert client.get(url, headers=other).status_code == 404
            assert update(other, 4, "forbidden", scope="project").status_code == 404
            assert client.delete(url, headers=other).status_code == 404
        revived, empty = join(stack, "owner")
        assert empty == []
        deliver()
        own = _drain_events(own_ws)
        assert len(own) == 1 and own[0]["annotation"]["data"]["payload"]["text"] == "second private text"
        peer = _drain_events(other_ws)
        assert len(peer) == 1 and peer[0]["operation"] == "delete" and peer[0]["annotation"] is None
        assert peer[0]["scope"] == "project" and peer[0]["revision"] == 4
        assert _drain_events(revived) == []
        assert update(author, 4, "public again", scope="project").status_code == 200
        deliver()
        for socket in (own_ws, other_ws, revived):
            changes = _drain_events(socket)
            assert len(changes) == 1 and changes[0]["annotation"]["data"]["payload"]["text"] == "public again"
        assert client.delete(url, headers=leader, params={"expectedRevision": 4}).status_code == 409
        assert client.delete(url, headers=leader, params={"expectedRevision": 5}).status_code == 204
        deliver()
        for socket in (own_ws, other_ws, revived):
            changes = _drain_events(socket)
            assert (
                len(changes) == 1 and changes[0]["operation"] == "delete" and changes[0]["annotation"] is None
            )


@pytest.mark.parametrize("method", ["put", "delete"])
def test_leader_mutation_observing_an_old_public_row_cannot_touch_a_new_private_row(
    method: str, client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from app.routers import scores

    score = _uploaded_score(client, ensemble)["id"]
    author, leader = (auth(ensemble[k]["accessToken"]) for k in ("member", "leader"))
    row = client.post(
        f"/api/scores/{score}/annotations",
        headers=author,
        json={"scope": "project", "data": _text_annotation("old")},
    ).json()
    url = f"/api/annotations/{row['id']}"
    read, proceed = Event(), Event()
    original = scores._editable_annotation

    def hold_reader(annotation_id, db, user):
        observed = original(annotation_id, db, user)
        if user.id == ensemble["leader"]["user"]["id"]:
            read.set()
            assert proceed.wait(8)
        return observed

    monkeypatch.setattr(scores, "_editable_annotation", hold_reader)
    with ThreadPoolExecutor(max_workers=1) as worker:
        if method == "put":
            laggard = worker.submit(
                client.put,
                url,
                headers=leader,
                json={"expectedRevision": 1, "data": _text_annotation("overwritten")},
            )
        else:
            laggard = worker.submit(
                client.delete, url, headers=leader
            )  # Legacy DELETE has no revision query.
        try:
            assert read.wait(8)
            result = client.put(
                url,
                headers=author,
                json={"expectedRevision": 1, "scope": "private", "data": _text_annotation("author only")},
            )
            assert result.status_code == 200, result.text
        finally:
            proceed.set()
        assert laggard.result(timeout=8).status_code == 404
    visible = client.get(url, headers=author).json()
    assert (
        visible["scope"] == "private"
        and visible["revision"] == 2
        and visible["data"]["payload"]["text"] == "author only"
    )


def test_two_author_updates_with_one_revision_have_one_winner(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from app.routers import scores

    score = _uploaded_score(client, ensemble)["id"]
    headers = auth(ensemble["member"]["accessToken"])
    row = client.post(
        f"/api/scores/{score}/annotations",
        headers=headers,
        json={"scope": "private", "data": _text_annotation("old")},
    ).json()
    url = f"/api/annotations/{row['id']}"
    both = Barrier(2)
    original = scores._editable_annotation

    def hold_at_first_revision(annotation_id, db, user):
        target = original(annotation_id, db, user)
        if target[0].revision == 1:
            both.wait(timeout=8)
        return target

    monkeypatch.setattr(scores, "_editable_annotation", hold_at_first_revision)
    with ThreadPoolExecutor(max_workers=2) as workers:
        responses = list(
            workers.map(
                lambda text: client.put(
                    url,
                    headers=headers,
                    json={"expectedRevision": 1, "scope": "project", "data": _text_annotation(text)},
                ),
                ["a", "b"],
            )
        )
    assert sorted(r.status_code for r in responses) == [200, 409]
    winner = next(r.json() for r in responses if r.status_code == 200)
    assert client.get(url, headers=headers).json() == winner


def test_public_rest_copy_is_retracted_even_when_its_socket_create_has_not_yet_arrived(
    client: TestClient,
    ensemble: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    repertoire = ensemble["repertoire"]["id"]
    score = _uploaded_score(client, ensemble)["id"]
    author, peer = (auth(ensemble[role]["accessToken"]) for role in ["member", "leader"])
    ws_path = f"/ws/repertoires/{repertoire}/annotations"
    pending = []
    hub = client.app.state.annotation_sync
    monkeypatch.setattr(hub, "publish", lambda *args: pending.append(args))
    with client.websocket_connect(ws_path) as ws:
        assert _join_annotations(ws, repertoire, ensemble["leader"]["accessToken"]) == []
        row = client.post(
            f"/api/scores/{score}/annotations",
            headers=author,
            json={"scope": "project", "data": _text_annotation("early")},
        ).json()
        uri = f"/api/annotations/{row['id']}"
        assert client.get(uri, headers=peer).json()["scope"] == "project"
        changed = client.put(
            uri,
            headers=author,
            json={"expectedRevision": 1, "scope": "private", "data": _text_annotation("unpublished")},
        )
        assert changed.status_code == 200
        with client.websocket_connect(ws_path) as late:
            assert _join_annotations(late, repertoire, ensemble["owner"]["accessToken"]) == []
            for args in pending:
                assert client.portal is not None
                client.portal.call(hub._broadcast, *args)
            events = _drain_events(ws)
            assert len(events) == 1 and events[0]["operation"] == "delete" and events[0]["annotation"] is None
            assert _drain_events(late) == []


def test_visibility_commit_cannot_overtake_an_inflight_project_frame(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    import asyncio
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from app.routers import scores

    score = _uploaded_score(client, ensemble)["id"]
    repertoire = ensemble["repertoire"]["id"]
    author = auth(ensemble["member"]["accessToken"])
    row = client.post(
        f"/api/scores/{score}/annotations",
        headers=author,
        json={"scope": "project", "data": _text_annotation("first")},
    ).json()
    url = f"/api/annotations/{row['id']}"
    hub = client.app.state.annotation_sync
    send = hub.send
    in_flight, release, ready_to_hide = Event(), Event(), Event()

    async def delayed(ws, message, payload, request_id=None):
        if (
            message == "ANNOTATION_EVENT"
            and payload.get("operation") == "upsert"
            and payload.get("revision") == 2
        ):
            in_flight.set()
            assert await asyncio.to_thread(release.wait, 8)
        await send(ws, message, payload, request_id)

    with client.websocket_connect(f"/ws/repertoires/{repertoire}/annotations") as peer:
        assert _join_annotations(peer, repertoire, ensemble["leader"]["accessToken"])[0]["id"] == row["id"]
        monkeypatch.setattr(hub, "send", delayed)
        assert (
            client.put(
                url, headers=author, json={"expectedRevision": 1, "data": _text_annotation("still public")}
            ).status_code
            == 200
        )
        assert in_flight.wait(8)
        editable = scores._editable_annotation

        def observed(*args):
            target = editable(*args)
            ready_to_hide.set()
            return target

        monkeypatch.setattr(scores, "_editable_annotation", observed)
        with ThreadPoolExecutor(max_workers=1) as workers:
            private = workers.submit(
                client.put,
                url,
                headers=author,
                json={
                    "expectedRevision": 2,
                    "scope": "private",
                    "data": _text_annotation("private after send"),
                },
            )
            try:
                assert ready_to_hide.wait(8) and not private.done()
            finally:
                release.set()
            assert private.result(timeout=8).status_code == 200
        event = peer.receive_json()["payload"]
        assert (
            event["operation"] == "upsert"
            and event["revision"] == 2
            and event["annotation"]["data"]["payload"]["text"] == "still public"
        )
        removal = peer.receive_json()["payload"]
        assert removal["operation"] == "delete" and removal["revision"] == 3 and removal["annotation"] is None
