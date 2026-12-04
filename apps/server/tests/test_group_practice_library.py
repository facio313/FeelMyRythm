from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import event

from app.models import SharedPracticeVersion

from .conftest import auth
from .test_scores_logs_musicxml import _uploaded_score


def test_group_version_discovery_scopes_projects_filters_before_paging_and_reads_only_summaries(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    path = f"/api/groups/{ensemble['group']['id']}/practice-versions"
    member, outsider = (auth(ensemble[role]["accessToken"]) for role in ("member", "outsider"))
    assert client.get(path).status_code == 401
    assert client.get(path, headers=outsider).status_code == 403
    assert client.get(path, headers=member).json()["versions"] == []
    score = _uploaded_score(client, ensemble, filename="Duet-악보.pdf")
    database = client.app.state.database
    stamp = datetime.now(UTC)
    identifiers = [str(uuid4()) for _ in range(27)]
    with database.session_factory() as db:
        for n, identifier in enumerate(identifiers):
            db.add(
                SharedPracticeVersion(
                    id=identifier,
                    score_id=score["id"],
                    name=f"첫 연습 {n:02d}",
                    tempo_map_revision=1,
                    start_measure=1,
                    with_count_in=True,
                    selected_part_ids=["한글_1%"] if n == 0 else [],
                    created_at=stamp,
                )
            )
        db.commit()

    queries: list[str] = []

    def record(
        _conn: object, _cursor: object, statement: str, _params: object, _ctx: object, _many: bool
    ) -> None:
        if "shared_practice_versions" in statement:
            queries.append(statement)

    event.listen(database.engine, "before_cursor_execute", record)
    try:

        def fetch(**params: str) -> dict[str, Any]:
            initial_count = len(queries)
            response = client.get(path, headers=member, params=params)
            assert len(queries) == initial_count + 1
            assert response.status_code == 200, response.text
            return response.json()

        first = fetch()
        assert len(first["versions"]) == 25
        # A newly saved version must not duplicate a row across the existing cursor.
        with database.session_factory() as db:
            db.add(
                SharedPracticeVersion(
                    score_id=score["id"],
                    name="Newer",
                    tempo_map_revision=1,
                    start_measure=1,
                    with_count_in=True,
                    selected_part_ids=[],
                )
            )
            db.commit()
        last = fetch(cursor=first["nextCursor"])
        assert last["nextCursor"] is None
        assert [row["id"] for row in first["versions"] + last["versions"]] == sorted(
            identifiers, reverse=True
        )
        for query in ("한글_1%", "%", "_", "첫 연습 00"):
            assert [r["id"] for r in fetch(q=query)["versions"]] == [identifiers[0]]
        for query in (ensemble["project"]["name"], ensemble["repertoire"]["title"], "viOLin", "악보.pdf"):
            assert fetch(q=query, kind="part")["versions"]
        assert not fetch(kind="full")["versions"]
        entry = fetch(q="한글")["versions"][0]
        assert entry["repertoireId"] == ensemble["repertoire"]["id"]
        assert entry["scoreId"] == score["id"] and entry["instrument"] == "violin"
        assert entry["selectedPartIds"] == ["한글_1%"]
        assert client.get(path, headers=member, params={"cursor": "broken"}).status_code == 422
        other_group = client.post("/api/groups", headers=outsider, json={"name": "Elsewhere"}).json()
        assert not client.get(f"/api/groups/{other_group['id']}/practice-versions", headers=outsider).json()[
            "versions"
        ]
    finally:
        event.remove(database.engine, "before_cursor_execute", record)
    reads = [q for q in queries if q.lstrip().upper().startswith("SELECT")]
    assert reads
    assert all("measure_map" not in q and "music_xml" not in q and " LIMIT " in q for q in reads)
