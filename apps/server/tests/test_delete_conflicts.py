from __future__ import annotations

import os
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, local
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, select

from app.config import Settings
from app.models import Score, StorageDeletionJob

from .conftest import auth
from .test_postgres_migration import _create_legacy_database, _drop_temporary_database
from .test_scores_logs_musicxml import _uploaded_score


@pytest.fixture(params=["sqlite", "postgresql"])
def settings(request: pytest.FixtureRequest, settings: Settings) -> Iterator[Settings]:
    if request.param == "sqlite":
        yield settings
        return
    url = os.environ.get("FMR_POSTGRES_TEST_URL")
    if not url:
        pytest.skip("FMR_POSTGRES_TEST_URL is not configured")
    isolated, name = _create_legacy_database(url)
    try:
        yield settings.model_copy(update={"database_url": isolated})
    finally:
        _drop_temporary_database(url, name)


@pytest.mark.parametrize("target", ["scores", "repertoire", "projects", "groups", "repertoire-and-score"])
def test_concurrent_delete_after_both_permission_checks(
    client: TestClient, ensemble: dict[str, Any], target: str
) -> None:
    score = _uploaded_score(client, ensemble)
    database = client.app.state.database
    with database.session_factory() as db:
        key = db.get(Score, score["id"]).storage_key
    paths = {
        "groups": "/api/groups/" + ensemble["group"]["id"],
        "projects": "/api/projects/" + ensemble["project"]["id"],
        "repertoire": "/api/repertoire/" + ensemble["repertoire"]["id"],
        "scores": "/api/scores/" + score["id"],
    }
    cross = target == "repertoire-and-score"
    first, second = ("repertoire", "scores") if cross else (target, target)
    both_authorized = Barrier(2, timeout=15)
    seen = local()

    def before_lock(conn: Any, cursor: Any, statement: str, *args: Any) -> None:
        if getattr(seen, "arrived", False):
            return
        if "FOR UPDATE" in statement or statement.startswith("UPDATE "):
            seen.arrived = True
            both_authorized.wait()

    def remove(resource: str, role: str) -> int:
        return client.delete(paths[resource], headers=auth(ensemble[role]["accessToken"])).status_code

    event.listen(database.engine, "before_cursor_execute", before_lock)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            left = pool.submit(remove, first, "owner")
            right = pool.submit(remove, second, "owner" if target == "groups" else "leader")
            codes = [left.result(timeout=30), right.result(timeout=30)]
    finally:
        event.remove(database.engine, "before_cursor_execute", before_lock)
    assert not both_authorized.broken
    if cross:
        assert codes[0] == 204 and codes[1] in (204, 404)
    else:
        assert sorted(codes) == [204, 404]
    with database.session_factory() as db:
        assert db.get(Score, score["id"]) is None
        assert (
            len(db.scalars(select(StorageDeletionJob).where(StorageDeletionJob.storage_key == key)).all())
            == 1
        )


def test_stale_deletion_cannot_remove_other_edits_or_new_tasks(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    headers = auth(ensemble["member"]["accessToken"])
    leader = auth(ensemble["leader"]["accessToken"])
    root = f"/api/repertoire/{ensemble['repertoire']['id']}"
    log = client.post(root + "/logs", headers=headers, json={"content": "Memo"}).json()
    original = {"expectedUpdatedAt": log["updatedAt"], "expectedTodos": {}}
    log_path = "/api/logs/" + log["id"]
    task = client.post(
        root + "/todos", headers=leader, json={"practiceLogId": log["id"], "content": "Bow"}
    ).json()
    task_path = "/api/todos/" + task["id"]
    assert client.request("DELETE", log_path, headers=headers, json=original).status_code == 409
    snapshot = {**original, "expectedTodos": {task["id"]: task["updatedAt"]}}
    changed = client.patch(task_path, headers=leader, json={"done": True}).json()
    assert client.request("DELETE", log_path, headers=headers, json=snapshot).status_code == 409
    assert (
        client.request(
            "DELETE", task_path, headers=leader, json={"expectedUpdatedAt": task["updatedAt"]}
        ).status_code
        == 409
    )
    assert client.get(task_path, headers=headers).json()["done"] is True
    assert (
        client.request(
            "DELETE", task_path, headers=leader, json={"expectedUpdatedAt": changed["updatedAt"]}
        ).status_code
        == 204
    )
    assert client.request("DELETE", log_path, headers=headers, json=snapshot).status_code == 409
    edited = client.patch(log_path, headers=leader, json={"content": "Practice"}).json()
    assert client.request("DELETE", log_path, headers=headers, json=original).status_code == 409
    assert client.get(log_path, headers=headers).json()["content"] == "Practice"
    assert (
        client.request(
            "DELETE", log_path, headers=headers, json={**original, "expectedUpdatedAt": edited["updatedAt"]}
        ).status_code
        == 204
    )
