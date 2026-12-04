from typing import Any

from fastapi.testclient import TestClient

from .conftest import auth, tempo_map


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
