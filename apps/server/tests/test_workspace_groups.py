from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import event

from .conftest import auth, tempo_map
from .test_scores_logs_musicxml import _uploaded_score


def test_patch_fields_reject_null_and_excess_text_but_allow_clearing_assignments(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    owner = auth(ensemble["owner"]["accessToken"])
    group = "/api/groups/" + ensemble["group"]["id"]
    project = "/api/projects/" + ensemble["project"]["id"]
    song = "/api/repertoire/" + ensemble["repertoire"]["id"]
    score = "/api/scores/" + _uploaded_score(client, ensemble)["id"]
    task = client.post(
        song + "/todos",
        headers=owner,
        json={"content": "Tune", "dueDate": "2026-08-23", "assigneeId": ensemble["member"]["user"]["id"]},
    ).json()
    todo = "/api/todos/" + task["id"]
    for path, field, size, create, base in (
        (group, "name", 160, "/api/groups", {}),
        (project, "name", 180, group + "/projects", {}),
        (song, "title", 255, project + "/repertoire", {}),
        (song, "composer", 180, project + "/repertoire", {"title": "Etude"}),
        (
            score,
            "instrument",
            120,
            song + "/scores/presign",
            {"filename": "Part.pdf", "contentType": "application/pdf", "sizeBytes": 10, "kind": "part"},
        ),
    ):
        valid = "곡" * (size - 3) + "음\u0301🎵"
        assert len(valid) == size
        assert client.post(create, headers=owner, json={**base, field: valid}).status_code == 201
        assert client.post(create, headers=owner, json={**base, field: valid + "악"}).status_code == 422
        assert client.patch(path, headers=owner, json={field: valid}).json()[field] == valid
        assert client.patch(path, headers=owner, json={field: valid + "악"}).status_code == 422
    for path, fields in (
        (group, ["name", "description"]),
        (project, ["name", "description"]),
        (song, ["title", "composer", "notes"]),
        (score, ["kind", "instrument"]),
        (todo, ["content", "done"]),
    ):
        for field in fields:
            res = client.patch(path, headers=owner, json={field: None})
            assert res.status_code == 422, (path, field, res.text)
        assert client.patch(path, headers=owner, json={}).status_code == 200
    result = client.patch(todo, headers=owner, json={"assigneeId": None, "dueDate": None})
    assert (
        result.status_code == 200 and result.json()["assigneeId"] is None and result.json()["dueDate"] is None
    )
    assert (
        client.put(
            score + "/settings",
            headers=owner,
            json={"kind": "part", "instrument": "악" * 121, "expectedMeasureMapRevision": 1, "regions": []},
        ).status_code
        == 422
    )


def test_only_one_simultaneous_transfer_wins_and_original_owner_may_leave(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    group = "/api/groups/" + ensemble["group"]["id"]
    owner, member, outsider = (auth(ensemble[key]["accessToken"]) for key in ("owner", "member", "outsider"))
    transfer = group + "/ownership"
    assert client.delete(group + "/membership", headers=owner).status_code == 409
    assert (
        client.post(
            transfer, headers=member, json={"newOwnerId": ensemble["leader"]["user"]["id"]}
        ).status_code
        == 403
    )
    assert (
        client.post(transfer, headers=owner, json={"newOwnerId": ensemble["owner"]["user"]["id"]}).status_code
        == 409
    )
    assert (
        client.post(
            transfer, headers=owner, json={"newOwnerId": ensemble["outsider"]["user"]["id"]}
        ).status_code
        == 404
    )
    assert client.delete(group + "/membership", headers=outsider).status_code == 403
    start = Barrier(2)

    def submit(key: str) -> tuple[int, str]:
        start.wait(timeout=10)
        reply = client.post(transfer, headers=owner, json={"newOwnerId": ensemble[key]["user"]["id"]})
        return reply.status_code, key

    with ThreadPoolExecutor(2) as pool:
        results = dict(pool.map(submit, ["member", "leader"]))
    assert set(results) == {200, 403}
    recipient = ensemble[results[200]]
    roles = {m["userId"]: m["role"] for m in client.get(group + "/members", headers=owner).json()}
    assert list(roles.values()).count("owner") == 1 and roles[recipient["user"]["id"]] == "owner"
    assert roles[ensemble["owner"]["user"]["id"]] == "leader"
    assert client.delete(group, headers=owner).status_code == 403
    assert client.delete(group + "/membership", headers=owner).status_code == 204
    assert client.get(group, headers=owner).status_code == 403
    new_headers = auth(recipient["accessToken"])
    assert client.get(group + "/projects", headers=new_headers).json()[0]["id"] == ensemble["project"]["id"]
    assert client.delete(group + "/membership", headers=new_headers).status_code == 409


def test_transfer_survives_old_owner_account_deletion(client: TestClient, ensemble: dict[str, Any]) -> None:
    group = "/api/groups/" + ensemble["group"]["id"]
    owner, member = (auth(ensemble[key]["accessToken"]) for key in ("owner", "member"))
    original = _uploaded_score(client, ensemble)
    assert (
        client.post(
            group + "/ownership", headers=owner, json={"newOwnerId": ensemble["member"]["user"]["id"]}
        ).status_code
        == 200
    )
    response = client.request(
        "DELETE",
        "/api/users/me",
        headers=owner,
        json={"email": ensemble["owner"]["user"]["email"], "currentPassword": "correct-horse-battery-staple"},
    )
    assert response.status_code == 204, response.text
    assert client.get(group, headers=member).json()["myRole"] == "owner"
    assert client.get("/api/scores/" + original["id"], headers=member).status_code == 200


def test_removal_clears_only_open_group_tasks_and_prevents_reassignment(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    owner = auth(ensemble["owner"]["accessToken"])
    member = ensemble["member"]["user"]
    group = "/api/groups/" + ensemble["group"]["id"]
    other = client.post("/api/groups", headers=owner, json={"name": "Solo"}).json()
    path = "/api/groups/" + other["id"]
    assert client.post(path + "/members", headers=owner, json={"email": member["email"]}).status_code == 201
    project = client.post(path + "/projects", headers=owner, json={"name": "Winter"}).json()
    external = client.post(
        "/api/projects/" + project["id"] + "/repertoire", headers=owner, json={"title": "Duet"}
    ).json()

    def task(song: str) -> str:
        res = client.post(
            "/api/repertoire/" + song + "/todos",
            headers=owner,
            json={"assigneeId": member["id"], "content": "Tune"},
        )
        assert res.status_code == 201
        task_id = res.json()["id"]
        assert isinstance(task_id, str)
        return "/api/todos/" + task_id

    pending, done, elsewhere = (
        task(song) for song in (ensemble["repertoire"]["id"], ensemble["repertoire"]["id"], external["id"])
    )
    assert client.patch(done, headers=owner, json={"done": True}).status_code == 200
    assert client.delete(group + "/members/" + member["id"], headers=owner).status_code == 204
    assert client.get(pending, headers=owner).json()["assigneeId"] is None
    for preserved in (done, elsewhere):
        assert client.get(preserved, headers=owner).json()["assigneeId"] == member["id"]
    assert client.patch(done, headers=owner, json={"done": False}).json()["assigneeId"] is None
    assert client.patch(pending, headers=owner, json={"assigneeId": member["id"]}).status_code == 422
    again = client.post(group + "/members", headers=owner, json={"email": member["email"]})
    assert again.status_code == 201
    for cleared in (pending, done):
        assert client.get(cleared, headers=owner).json()["assigneeId"] is None
    assert client.get(elsewhere, headers=owner).json()["assigneeId"] == member["id"]
    assert client.patch(pending, headers=owner, json={"assigneeId": member["id"]}).is_success
    participant = auth(ensemble["member"]["accessToken"])
    assert client.delete(group + "/membership", headers=participant).status_code == 204
    assert client.get(pending, headers=owner).json()["assigneeId"] is None
    assert client.get(elsewhere, headers=owner).json()["assigneeId"] == member["id"]


def _race_assignment_and_removal(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.routers import groups, repertoire

    owner = auth(ensemble["owner"]["accessToken"])
    member_id = ensemble["member"]["user"]["id"]
    group = f"/api/groups/{ensemble['group']['id']}"
    task = client.post(
        f"/api/repertoire/{ensemble['repertoire']['id']}/todos",
        headers=owner,
        json={"content": "Tune", "assigneeId": member_id},
    ).json()
    path = f"/api/todos/{task['id']}"
    # The removal already holds the member's account lock. Let the update reach
    # its assignee check before removal clears open tasks. Both operations use
    # the real database and HTTP handlers.
    before_assignment = repertoire._assignee_available
    before_removal = groups._remove_membership
    ready = Barrier(2)

    def check(*args: Any, **kwargs: Any) -> bool:
        ready.wait(timeout=10)
        return before_assignment(*args, **kwargs)

    def remove(*args: Any, **kwargs: Any) -> None:
        ready.wait(timeout=10)
        before_removal(*args, **kwargs)

    with monkeypatch.context() as patch, ThreadPoolExecutor(2) as pool:
        patch.setattr(repertoire, "_assignee_available", check)
        patch.setattr(groups, "_remove_membership", remove)
        request = pool.submit(
            client.patch,
            path,
            headers=owner,
            json={"content": "Stale", "assigneeId": member_id, "expectedUpdatedAt": task["updatedAt"]},
        )
        assert client.delete(f"{group}/members/{member_id}", headers=owner).status_code == 204
        assert request.result().status_code == 409
    current = client.get(path, headers=owner).json()
    assert current["content"] == task["content"] and current["assigneeId"] is None
    assert current["updatedAt"] != task["updatedAt"]
    assert client.patch(path, headers=owner, json={"assigneeId": member_id}).status_code == 422
    member = auth(ensemble["member"]["accessToken"])
    assert client.patch(path, headers=member, json={"done": True}).status_code == 403


def _recheck_pending_todo_edit(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.routers import repertoire

    owner = auth(ensemble["owner"]["accessToken"])
    leader = auth(ensemble["leader"]["accessToken"])
    owner_id = ensemble["owner"]["user"]["id"]
    leader_id = ensemble["leader"]["user"]["id"]
    role = f"/api/groups/{ensemble['group']['id']}/members/{leader_id}"
    task = client.post(
        f"/api/repertoire/{ensemble['repertoire']['id']}/todos",
        headers=owner,
        json={"content": "Tune", "assigneeId": owner_id},
    ).json()
    path = f"/api/todos/{task['id']}"
    assert client.patch(path, headers=owner, json={"done": True}).status_code == 200
    original = repertoire._assignee_available

    def race(headers: dict[str, str], target: str, change: dict[str, str], expected: int) -> None:
        started, release = Event(), Event()

        def pause(*args: Any, **kwargs: Any) -> bool:
            started.set()
            assert release.wait(10)
            return original(*args, **kwargs)

        with ThreadPoolExecutor(1) as pool:
            with monkeypatch.context() as patch:
                patch.setattr(repertoire, "_assignee_available", pause)
                request = pool.submit(client.patch, path, headers=headers, json={"done": False})
                assert started.wait(10)
            try:
                assert client.patch(target, headers=owner, json=change).status_code == 200
            finally:
                release.set()
            assert request.result().status_code == expected

    race(leader, role, {"role": "member"}, 403)
    race(owner, path, {"assigneeId": leader_id}, 409)
    current = client.get(path, headers=owner).json()
    assert current["done"] is True and current["assigneeId"] == leader_id


def test_repertoire_listing_uses_one_aggregate_statement_without_multiplying_counts(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    leader = auth(ensemble["leader"]["accessToken"])
    song = ensemble["repertoire"]["id"]
    url = "/api/repertoire/" + song
    listing = "/api/projects/" + ensemble["project"]["id"] + "/repertoire"
    for i in range(2):
        _uploaded_score(client, ensemble)
        assert (
            client.put(
                url + "/tempomap", headers=leader, json={"expectedRevision": i, "data": tempo_map(song, i)}
            ).status_code
            == 200
        )
    deleted = _uploaded_score(client, ensemble)
    assert client.delete("/api/scores/" + deleted["id"], headers=leader).status_code == 204
    pending = client.post(
        url + "/scores/presign",
        headers=leader,
        json={"filename": "Pending.pdf", "contentType": "application/pdf", "sizeBytes": 12, "kind": "part"},
    )
    assert pending.status_code == 201
    for i in range(4):
        task = client.post(url + "/todos", headers=leader, json={"content": f"Task {i}"})
        assert task.status_code == 201
    assert client.patch("/api/todos/" + task.json()["id"], headers=leader, json={"done": True}).is_success

    def query_count(size: int) -> int:
        queries: list[str] = []

        def capture(_conn: Any, _cursor: Any, text: str, *_: Any) -> None:
            if text.lstrip().upper().startswith("SELECT"):
                queries.append(text)

        assert isinstance(client.app, FastAPI)
        engine = client.app.state.database.engine
        event.listen(engine, "before_cursor_execute", capture)
        try:
            items = client.get(listing, headers=leader).json()
        finally:
            event.remove(engine, "before_cursor_execute", capture)
        assert sum(any(t in q for t in ("tempo_map_revisions", "todos", "scores")) for q in queries) == 1
        assert len(items) == size
        for item in items:
            assert (item["currentTempoMapRevision"], item["scoreCount"], item["openTodoCount"]) == (
                (2, 2, 3) if item["id"] == song else (0, 0, 0)
            )
        return len(queries)

    baseline = query_count(1)
    for i in range(49):
        assert client.post(listing, headers=leader, json={"title": f"Ballad {i}"}).status_code == 201
    assert query_count(50) == baseline
