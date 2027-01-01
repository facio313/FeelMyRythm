from datetime import UTC, datetime
from typing import Any

from fastapi.testclient import TestClient

from app.models import PracticeLog, Todo

from .conftest import auth


def test_sqlite_journal_returns_explicit_utc_times(client: TestClient, ensemble: dict[str, Any]) -> None:
    headers = auth(ensemble["member"]["accessToken"])
    root = f"/api/repertoire/{ensemble['repertoire']['id']}"
    start = datetime.now(UTC)
    for resource in ("logs", "todos"):
        response = client.post(f"{root}/{resource}", headers=headers, json={"content": "Test"})
        assert response.status_code == 201
        entries = client.get(f"{root}/{resource}", headers=headers).json()
        row = next(item for item in entries if item["id"] == response.json()["id"])
        for field in ("createdAt", "updatedAt"):
            assert start <= datetime.fromisoformat(row[field]) <= datetime.now(UTC)


def test_journal_crossing_midnight_keeps_the_recorded_instant(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    headers = auth(ensemble["member"]["accessToken"])
    root = f"/api/repertoire/{ensemble['repertoire']['id']}"
    times = [datetime(2026, 5, 31, 14, 59, 59, tzinfo=UTC), datetime(2026, 5, 31, 15, 0, 1, tzinfo=UTC)]
    for resource, model in (("logs", PracticeLog), ("todos", Todo)):
        for when in times:
            content = when.strftime("%H-%M-%S")
            created = client.post(f"{root}/{resource}", headers=headers, json={"content": content})
            assert created.status_code == 201
            row_id = created.json()["id"]
            with client.app.state.database.session_factory() as db:
                row = db.get(model, row_id)
                assert row is not None
                row.created_at = when
                row.updated_at = when
                db.commit()
        response = client.get(f"{root}/{resource}", headers=headers)
        assert response.status_code == 200
        by_content = {item["content"]: item for item in response.json()}
        for when in times:
            entry = by_content[when.strftime("%H-%M-%S")]
            for field in ("createdAt", "updatedAt"):
                assert datetime.fromisoformat(entry[field]) == when
