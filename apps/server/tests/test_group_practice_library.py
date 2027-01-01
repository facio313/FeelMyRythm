from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from threading import Barrier
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, update

from app.models import GroupMember, SharedPracticeVersion

from .conftest import auth, tempo_map
from .test_scores_logs_musicxml import _uploaded_score


def test_duplicate_requests_converge_without_consuming_another_leaders_tag_revision(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    owner = auth(ensemble["owner"]["accessToken"])
    leader = auth(ensemble["leader"]["accessToken"])
    piece = ensemble["repertoire"]["id"]
    score = _uploaded_score(client, ensemble)["id"]
    assert client.put(
        f"/api/repertoire/{piece}/tempomap",
        headers=owner,
        json={"expectedRevision": 0, "data": tempo_map(piece)},
    ).is_success
    path = f"/api/scores/{score}/practice-versions"
    content = {
        "name": "Same take",
        "tempoMapRevision": 1,
        "startMeasure": 2,
        "withCountIn": False,
        "selectedPartIds": [],
        "expectedMeasureMapRevision": 0,
        "expectedMeasureMapId": None,
        "tags": ["야간", "천천히"],
        "requestId": str(uuid4()),
    }
    start = Barrier(2)

    def submit() -> dict[str, Any]:
        start.wait(timeout=5)
        response = client.post(path, headers=owner, json=content)
        assert response.status_code == 201
        result: dict[str, Any] = response.json()
        return result

    with ThreadPoolExecutor(2) as pool:
        pending = [pool.submit(submit) for _ in range(2)]
        first, retry = [task.result(timeout=12) for task in pending]
    assert first == retry
    assert client.get(path, headers=leader).json() == [first]
    tags_path = f"{path}/{first['id']}/tags"
    for labels in (["야간", "천천히"], [" 야간 ", "천천히 ", " "], ["야간", "천천히", "야간"]):
        unchanged = client.put(tags_path, headers=owner, json={"tags": labels, "expectedTagRevision": 1})
        assert unchanged.status_code == 200
        assert unchanged.json() == first
    changed = client.put(tags_path, headers=leader, json={"tags": ["공연"], "expectedTagRevision": 1})
    assert changed.status_code == 200
    assert changed.json()["tagRevision"] == 2
    assert client.post(path, headers=owner, json=content).json() == changed.json()
    copy = client.post(path, headers=owner, json={**content, "requestId": str(uuid4())})
    assert copy.status_code == 201
    assert copy.json()["id"] != first["id"]
    assert copy.json()["tags"] == content["tags"]
    assert len(client.get(path, headers=leader).json()) == 2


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


def test_score_version_picker_fetches_one_set_of_lightweight_summaries(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    member = auth(ensemble["member"]["accessToken"])
    score = _uploaded_score(client, ensemble)["id"]
    database = client.app.state.database
    queries: list[str] = []
    with database.session_factory() as db:
        db.add_all(
            SharedPracticeVersion(
                score_id=score,
                name=f"Take {n}",
                tempo_map_revision=1,
                start_measure=n + 1,
                with_count_in=True,
                selected_part_ids=["P1"],
                selected_part_names={"P1": "Viola"},
            )
            for n in range(100)
        )
        db.commit()

    def record(
        _conn: object, _cursor: object, statement: str, _params: object, _ctx: object, _many: bool
    ) -> None:
        if "shared_practice_versions" in statement:
            queries.append(statement)

    event.listen(database.engine, "before_cursor_execute", record)
    try:
        response = client.get(f"/api/scores/{score}/practice-versions", headers=member)
    finally:
        event.remove(database.engine, "before_cursor_execute", record)
    assert response.status_code == 200
    rows = response.json()
    assert len(rows) == 100
    assert {row["startMeasure"] for row in rows} == set(range(1, 101))
    assert all(
        {"selectedPartNames", "selectedPartIds", "accompaniment", "measureMap"}.isdisjoint(row)
        for row in rows
    )
    assert len(queries) == 1
    for column in ("selected_part_ids", "selected_part_names", "measure_map", "music_xml"):
        assert column not in queries[0]


def test_role_loss_during_original_read_prevents_group_version_creation(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.routers import practice_versions

    from .conftest import tempo_map
    from .test_accompaniment_files import MIME, XML

    headers = auth(ensemble["leader"]["accessToken"])
    repertoire = ensemble["repertoire"]["id"]
    assert client.put(
        f"/api/repertoire/{repertoire}/tempomap",
        headers=headers,
        json={"expectedRevision": 0, "data": tempo_map(repertoire)},
    ).is_success
    score = _uploaded_score(
        client, ensemble, filename="parts.musicxml", payload=XML.encode(), content_type=MIME
    )["id"]
    path = f"/api/scores/{score}/practice-versions"
    original_read = practice_versions.original_part_ids

    def demote_during_read(*args: Any) -> set[str]:
        parts = original_read(*args)
        with client.app.state.database.session_factory() as other:
            other.execute(
                update(GroupMember)
                .where(
                    GroupMember.group_id == ensemble["group"]["id"],
                    GroupMember.user_id == ensemble["leader"]["user"]["id"],
                )
                .values(role="member")
            )
            other.commit()
        return parts

    monkeypatch.setattr(practice_versions, "original_part_ids", demote_during_read)
    result = client.post(
        path,
        headers=headers,
        json={
            "name": "Lost role",
            "tempoMapRevision": 1,
            "startMeasure": 1,
            "withCountIn": True,
            "expectedMeasureMapId": None,
            "expectedMeasureMapRevision": 0,
            "selectedPartIds": ["P1"],
        },
    )
    assert result.status_code == 403, result.text
    assert client.get(path, headers=headers).json() == []


def test_selected_names_follow_the_saved_source_and_disappear_on_withdrawal(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    from .conftest import tempo_map
    from .test_accompaniment_files import MIME, XML

    group = f"/api/groups/{ensemble['group']['id']}/practice-versions"
    repertoire = ensemble["repertoire"]["id"]
    leader, member = (auth(ensemble[role]["accessToken"]) for role in ("leader", "member"))
    assert (
        client.put(
            f"/api/repertoire/{repertoire}/tempomap",
            headers=leader,
            json={"expectedRevision": 0, "data": tempo_map(repertoire)},
        ).status_code
        == 200
    )
    score = _uploaded_score(client, ensemble)["id"]
    accompaniment = f"/api/scores/{score}/accompaniment"
    base = dict(
        tempoMapRevision=1,
        startMeasure=1,
        withCountIn=True,
        expectedMeasureMapId=None,
        expectedMeasureMapRevision=0,
        selectedPartIds=["P2"],
    )

    def publish(label: str, previous: str | None = None) -> str:
        xml = (
            XML.replace("P1", "P2")
            .replace("피아노", label)
            .replace(
                "</part-list>", '<score-part id="P1"><part-name>Voice</part-name></score-part></part-list>'
            )
        )
        params = {"filename": "duet.mxl"}
        if previous:
            params["expectedApprovedJobId"] = previous
        res = client.put(
            accompaniment + "/file",
            headers={**leader, "Content-Type": MIME},
            params=params,
            content=xml.encode(),
        )
        assert res.status_code == 200, res.text
        return res.json()["approvedJobId"]

    def save(score_id: str, **values: Any) -> str:
        path = f"/api/scores/{score_id}/practice-versions"
        res = client.post(path, headers=leader, json={**base, **values})
        assert res.status_code == 201, res.text
        return path + "/" + res.json()["id"]

    def search(q: str) -> dict[str, dict[str, str]]:
        res = client.get(group, headers=member, params={"q": q})
        assert res.status_code == 200, res.text
        return {r["name"]: r["selectedPartNames"] for r in res.json()["versions"]}

    old = publish("Piano")
    a = save(score, name="A", approvedJobId=old)  # Legacy client, no labels or click preference.
    new = publish("피아노", old)
    b = save(score, name="B", approvedJobId=new, selectedPartNames={"P2": "Wrong"}, withBeatClicks=False)
    for path, expected, clicks in [(a, "Piano", True), (b, "피아노", False)]:
        detail = client.get(path, headers=member).json()
        assert detail["selectedPartIds"] == ["P2"] and detail["selectedPartNames"] == {"P2": expected}
        assert detail["withBeatClicks"] is clicks
    assert search("piAnO") == {"A": {"P2": "Piano"}}
    assert search("피아노") == {"B": {"P2": "피아노"}}
    assert search("Wrong") == search("Voice") == {}
    # A score's registered instrument ("violin") and names of selected parts are independent.
    assert set(search("violin")) == set(search("P2")) == {"A", "B"}

    # For a primary MusicXML file the client supplies names from the score already open on screen.
    original = _uploaded_score(
        client,
        ensemble,
        filename="parts.musicxml",
        payload=XML.replace("P1", "P2").replace("피아노", "Flute").encode(),
        content_type=MIME,
    )["id"]
    c = save(original, name="C", selectedPartNames={"P2": "Flute"}, withBeatClicks=False)
    d = save(original, name="D")
    assert search("Flute") == {"C": {"P2": "Flute"}}
    assert client.get(d, headers=member).json()["selectedPartNames"] == {}
    path = f"/api/scores/{original}/practice-versions"
    for rejected in (
        {"selectedPartIds": ["P1"]},
        {"selectedPartNames": {"P1": "Voice"}},
        {"selectedPartNames": {"P2": "x" * 257}},
        {"withBeatClicks": "false"},
    ):
        assert (
            client.post(path, headers=leader, json={**base, "name": "Rejected", **rejected}).status_code
            == 422
        )
    assert (
        client.put(
            accompaniment, headers=leader, json={"draftJobId": None, "expectedApprovedJobId": new}
        ).status_code
        == 204
    )
    assert search("Piano") == search("피아노") == {}
    assert search("P2") == {"A": {}, "B": {}, "C": {"P2": "Flute"}, "D": {}}
    for path in (a, b):
        withdrawn = client.get(path, headers=member).json()
        assert withdrawn["selectedPartIds"] == ["P2"] and withdrawn["selectedPartNames"] == {}
        assert withdrawn["accompaniment"] is None
    assert client.get(c, headers=member).json()["selectedPartNames"] == {"P2": "Flute"}


def test_saved_score_classification_survives_source_edits_and_distinguishes_legacy_rows(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    from .conftest import tempo_map

    leader, member, outsider = (
        auth(ensemble[role]["accessToken"]) for role in ("leader", "member", "outsider")
    )
    group = f"/api/groups/{ensemble['group']['id']}/practice-versions"
    rep = ensemble["repertoire"]["id"]
    score = _uploaded_score(client, ensemble, filename="Study.pdf")["id"]
    api = f"/api/scores/{score}"
    versions = api + "/practice-versions"
    assert (
        client.put(
            f"/api/repertoire/{rep}/tempomap",
            headers=leader,
            json={"expectedRevision": 0, "data": tempo_map(rep)},
        ).status_code
        == 200
    )
    base = dict(
        tempoMapRevision=1,
        startMeasure=1,
        withCountIn=True,
        expectedMeasureMapId=None,
        expectedMeasureMapRevision=0,
        selectedPartIds=[],
    )

    def save(name: str) -> dict[str, Any]:
        settings = client.get(api + "/settings", headers=leader).json()
        current = settings["measureMap"]
        res = client.post(
            versions,
            headers=leader,
            json={
                **base,
                "name": name,
                "expectedMeasureMapId": current["id"] if current else None,
                "expectedMeasureMapRevision": current["revision"] if current else 0,
            },
        )
        assert res.status_code == 201, res.text
        return res.json()

    def search(query: str, kind: str) -> list[dict[str, Any]]:
        res = client.get(group, headers=member, params={"q": query, "kind": kind})
        assert res.status_code == 200
        return res.json()["versions"]

    first = save("Early")
    assert (first["kind"], first["instrument"]) == ("part", "violin")
    with client.app.state.database.session_factory() as db:
        legacy = SharedPracticeVersion(
            name="Legacy",
            score_id=score,
            tempo_map_revision=1,
            start_measure=1,
            with_count_in=True,
            selected_part_ids=[],
        )
        db.add(legacy)
        db.commit()
        older = legacy.id
    assert client.patch(api, headers=leader, json={"kind": "full", "instrument": ""}).status_code == 200
    stale = client.post(versions, headers=leader, json={**base, "name": "Stale settings"})
    assert stale.status_code == 409
    assert stale.json()["detail"]["code"] == "practice_mapping_changed"
    blank = save("No instrument")
    assert (blank["kind"], blank["instrument"]) == ("full", "")
    assert client.patch(api, headers=leader, json={"kind": "full", "instrument": "Cello"}).status_code == 200
    latest = save("Current")
    assert {r["id"] for r in search("violin", "part")} == {first["id"]}
    assert search("violin", "full") == search("Cello", "part") == []
    matches = search("Cello", "full")
    assert {r["id"]: r["hasSavedScoreMetadata"] for r in matches} == {older: False, latest["id"]: True}
    assert {(r["kind"], r["instrument"]) for r in matches} == {("full", "Cello")}
    assert {r["id"] for r in search("", "full")} == {older, blank["id"], latest["id"]}
    assert search("No instrument", "full")[0]["instrument"] == ""
    summaries = client.get(versions, headers=member).json()
    for summary in summaries:
        detail = client.get(versions + "/" + summary["id"], headers=member).json()
        assert (summary["kind"], summary["instrument"]) == (detail["kind"], detail["instrument"])
        if detail["id"] == older:
            assert detail["kind"] is None and detail["instrument"] is None
        else:
            expected = next(v for v in (first, blank, latest) if v["id"] == detail["id"])
            assert (detail["kind"], detail["instrument"]) == (expected["kind"], expected["instrument"])
    assert client.post(versions, headers=member, json={**base, "name": "Denied"}).status_code == 403
    assert client.get(group, headers=outsider).status_code == 403
