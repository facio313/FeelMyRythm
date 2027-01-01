from typing import Any

from fastapi.testclient import TestClient

from .conftest import auth, tempo_map
from .test_scores_logs_musicxml import _uploaded_score
from .test_websocket import _join


def test_room_uses_the_requested_repertoire_revision_and_its_measure_limit(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    repertoire_id = ensemble["repertoire"]["id"]
    headers = auth(ensemble["leader"]["accessToken"])
    body = {"repertoireId": repertoire_id}
    original = tempo_map(repertoire_id)
    endpoint = f"/api/repertoire/{repertoire_id}/tempomap"
    assert client.put(endpoint, headers=headers, json={"expectedRevision": 0, "data": original}).is_success
    revised = tempo_map(repertoire_id, revision=1, total_measures=8)
    assert client.put(endpoint, headers=headers, json={"expectedRevision": 1, "data": revised}).is_success

    history = client.get(f"{endpoint}/history", headers=auth(ensemble["member"]["accessToken"]))
    assert history.is_success
    assert [row["revision"] for row in history.json()] == [2, 1]
    assert all(set(row) == {"revision", "createdAt"} for row in history.json())
    assert (
        client.get(f"{endpoint}/history", headers=auth(ensemble["outsider"]["accessToken"])).status_code
        == 403
    )

    for request, revision, measures in ((body, 2, 8), ({**body, "tempoMapRevision": 1}, 1, 32)):
        response = client.post("/api/rooms", headers=headers, json=request)
        assert response.status_code == 201, response.text
        room = response.json()
        assert room["tempoMapRevision"] == revision
        info = {
            "groupName": ensemble["group"]["name"],
            "projectName": ensemble["project"]["name"],
            "repertoireTitle": ensemble["repertoire"]["title"],
        }
        path = "/api/rooms/" + room["roomId"]
        invited = client.get(path, headers=auth(ensemble["member"]["accessToken"]))
        assert invited.status_code == 200
        assert all(room[key] == invited.json()[key] == value for key, value in info.items())
        for visitor, expected in (({}, 401), (auth(ensemble["outsider"]["accessToken"]), 403)):
            refused = client.get(path, headers=visitor)
            assert refused.status_code == expected
            assert all(name not in refused.text for name in info.values())
        assert client.app.state.rooms.get(room["roomId"]).total_measures == measures
    for bad_revision, status in ((0, 422), (1.5, 422), (999, 404)):
        assert (
            client.post(
                "/api/rooms", headers=headers, json={**body, "tempoMapRevision": bad_revision}
            ).status_code
            == status
        )
    assert (
        client.post(
            "/api/rooms",
            headers=auth(ensemble["member"]["accessToken"]),
            json={**body, "tempoMapRevision": 1},
        ).status_code
        == 403
    )


def test_invitations_keep_distinct_songs_with_identical_names_and_revision(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    leader = auth(ensemble["leader"]["accessToken"])
    member_token = ensemble["member"]["accessToken"]
    member = auth(member_token)
    original = ensemble["repertoire"]
    route = f"/api/projects/{ensemble['project']['id']}/repertoire"
    duplicate = client.post(
        route,
        headers=leader,
        json={"title": original["title"], "composer": original["composer"]},
    )
    assert duplicate.status_code == 201
    songs = {original["id"]: 32, duplicate.json()["id"]: 16}
    assert len(songs) == 2
    for song, measures in songs.items():
        tempo = tempo_map(song, total_measures=measures)
        saved = client.put(
            f"/api/repertoire/{song}/tempomap",
            headers=leader,
            json={"expectedRevision": 0, "data": tempo},
        )
        assert saved.status_code == 200 and saved.json()["revision"] == 1
    choices = client.get(route, headers=leader).json()
    assert {choice["id"] for choice in choices} == set(songs)
    assert all(choice["currentTempoMapRevision"] == 1 for choice in choices)
    for song, measures in songs.items():
        created = client.post(
            "/api/rooms", headers=leader, json={"repertoireId": song, "tempoMapRevision": 1}
        )
        assert created.status_code == 201
        room_id = created.json()["roomId"]
        invitation = client.get(f"/api/rooms/{room_id}", headers=member).json()
        assert invitation["repertoireId"] == song and invitation["tempoMapRevision"] == 1
        assert invitation["groupName"] == ensemble["group"]["name"]
        assert invitation["projectName"] == ensemble["project"]["name"]
        assert invitation["repertoireTitle"] == original["title"]
        pinned = client.get(f"/api/repertoire/{song}/tempomap/revisions/1", headers=member)
        assert pinned.json()["data"]["totalMeasures"] == measures
        with client.websocket_connect(f"/ws/rooms/{room_id}") as joined:
            event = _join(joined, room_id, member_token)["payload"]
            assert event["repertoireId"] == song and event["tempoMapRevision"] == 1


def test_room_rejoins_keep_tempo_but_read_current_score_positions_after_a_group_snapshot(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    owner = auth(ensemble["owner"]["accessToken"])
    leader = auth(ensemble["leader"]["accessToken"])
    member = auth(ensemble["member"]["accessToken"])
    song = ensemble["repertoire"]["id"]
    tempo = f"/api/repertoire/{song}/tempomap"
    score = "/api/scores/" + _uploaded_score(client, ensemble)["id"]

    def save_tempo(revision: int, measures: int) -> int:
        response = client.put(
            tempo,
            headers=owner,
            json={"expectedRevision": revision, "data": tempo_map(song, revision, measures)},
        )
        assert response.status_code == 200
        return int(response.json()["revision"])

    def save_positions(revision: int, page: int) -> dict[str, Any]:
        response = client.put(
            score + "/measure-map",
            headers=leader,
            json={
                "expectedRevision": revision,
                "measureNumberOffset": revision,
                "regions": [
                    {"measureNumber": 4, "page": page, "rect": {"x": 0.1, "y": 0.2, "w": 0.6, "h": 0.2}}
                ],
            },
        )
        assert response.status_code == 200
        result: dict[str, Any] = response.json()
        return result

    selected = save_tempo(0, 32)
    before = save_positions(0, 1)
    versions = score + "/practice-versions"
    saved = client.post(
        versions,
        headers=leader,
        json={
            "name": "Study",
            "tempoMapRevision": selected,
            "startMeasure": 4,
            "withCountIn": False,
            "selectedPartIds": [],
            "expectedMeasureMapRevision": before["revision"],
            "expectedMeasureMapId": before["id"],
        },
    )
    assert saved.status_code == 201
    lookup = versions + "/" + saved.json()["id"]
    # The owner saved a newer tempo between the leader's selection and room creation.
    assert save_tempo(1, 24) == 2
    created = client.post(
        "/api/rooms", headers=leader, json={"repertoireId": song, "tempoMapRevision": selected}
    )
    assert created.status_code == 201
    room_id = created.json()["roomId"]
    assert created.json()["tempoMapRevision"] == selected == 1
    with client.websocket_connect(f"/ws/rooms/{room_id}") as first:
        assert _join(first, room_id, ensemble["member"]["accessToken"])["payload"]["tempoMapRevision"] == 1

    changed = save_positions(1, 2)
    assert save_tempo(2, 16) == 3
    for user in ("member", "owner"):
        token = ensemble[user]["accessToken"]
        detail = client.get(f"/api/rooms/{room_id}", headers=auth(token)).json()
        assert detail["tempoMapRevision"] == selected
        pinned = client.get(f"{tempo}/revisions/{selected}", headers=auth(token)).json()
        assert pinned["data"]["totalMeasures"] == 32
        assert pinned["data"]["revision"] == pinned["revision"] == selected
        assert pinned["data"]["repertoireItemId"] == pinned["repertoireId"] == song
        with client.websocket_connect(f"/ws/rooms/{room_id}") as joined:
            event = _join(joined, room_id, token)["payload"]
            assert event["tempoMapRevision"] == selected and event["repertoireId"] == song
        current = client.get(score + "/settings", headers=auth(token)).json()["measureMap"]
        assert current["revision"] == changed["revision"] == 2
        assert current["regions"][0]["page"] == 2 and current["measureNumberOffset"] == 1
    historic = client.get(lookup, headers=member).json()
    assert historic["tempoMapRevision"] == selected
    assert historic["measureMap"]["regions"][0]["page"] == 1
    assert historic["measureMap"]["measureNumberOffset"] == 0
    fresh = client.post("/api/rooms", headers=leader, json={"repertoireId": song})
    assert fresh.status_code == 201 and fresh.json()["tempoMapRevision"] == 3
