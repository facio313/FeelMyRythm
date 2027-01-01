from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import event

from app.models import Todo
from tests.conftest import auth


def test_todo_names_follow_the_repertoire_group_and_clear_on_reassignment(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    owner = auth(ensemble["owner"]["accessToken"])
    member = ensemble["member"]
    actor = auth(member["accessToken"])
    other = auth(ensemble["outsider"]["accessToken"])
    root = f"/api/repertoire/{ensemble['repertoire']['id']}/todos"
    created = client.post(root, headers=owner, json={"content": "Sight reading"})
    assert created.status_code == 201
    task_id = created.json()["id"]
    route = f"/api/todos/{task_id}"
    assert isinstance(client.app, FastAPI)
    with client.app.state.database.session_factory() as db:
        db.get_one(Todo, task_id).legacy_assignee = "Old assignment"
        db.commit()
    renamed = client.patch(route, headers=owner, json={"content": "New subject"})
    assert renamed.json()["legacyAssignee"] == "Old assignment"
    assert renamed.json()["assigneeDisplayName"] is None
    for who in (ensemble["owner"], member):
        response = client.patch(route, headers=owner, json={"assigneeId": who["user"]["id"]})
        assert response.status_code == 200
        for row in (
            response.json(),
            client.get(route, headers=actor).json(),
            client.get(root, headers=actor).json()[0],
        ):
            assert row["assigneeDisplayName"] == who["user"]["displayName"]
            assert row["legacyAssignee"] is None
            assert "email" not in row
    assert client.get(route, headers=other).status_code == 403
    assert client.get(root, headers=other).status_code == 403
    assert client.patch(route, headers=actor, json={"done": True}).status_code == 200
    removed = client.delete(
        f"/api/groups/{ensemble['group']['id']}/members/{member['user']['id']}", headers=owner
    )
    assert removed.status_code == 204
    assert client.get(root, headers=actor).status_code == 403
    for row in (client.get(route, headers=owner).json(), client.get(root, headers=owner).json()[0]):
        assert row["assigneeId"] == member["user"]["id"]
        assert row["assigneeDisplayName"] is None
        assert row["legacyAssignee"] is None
    cleared = client.patch(route, headers=owner, json={"assigneeId": None})
    assert cleared.json()["assigneeDisplayName"] is None
    assert cleared.json()["legacyAssignee"] is None


def test_todo_display_names_do_not_load_profiles_per_row(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    owner = auth(ensemble["owner"]["accessToken"])
    route = f"/api/repertoire/{ensemble['repertoire']['id']}/todos"
    assert isinstance(client.app, FastAPI)
    db = client.app.state.database
    reads: list[str] = []

    def count_read(_conn: object, _cursor: object, statement: str, *_rest: object) -> None:
        if statement.lstrip().upper().startswith("SELECT"):
            reads.append(statement)

    def read_count() -> int:
        event.listen(db.engine, "before_cursor_execute", count_read)
        try:
            before = len(reads)
            response = client.get(route, headers=owner)
            assert response.status_code == 200
            return len(reads) - before
        finally:
            event.remove(db.engine, "before_cursor_execute", count_read)

    empty_reads = read_count()
    for who in ("owner", "leader", "member"):
        assigned = ensemble[who]["user"]
        created = client.post(route, headers=owner, json={"content": who, "assigneeId": assigned["id"]})
        assert created.status_code == 201
        assert created.json()["assigneeDisplayName"] == assigned["displayName"]
    assert read_count() == empty_reads
    assert {task["assigneeDisplayName"] for task in client.get(route, headers=owner).json()} == {
        "Owner",
        "Leader",
        "Member",
    }
