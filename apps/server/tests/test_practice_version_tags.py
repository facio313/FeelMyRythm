from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from typing import Any
from uuid import uuid4

from fastapi.testclient import TestClient

from app.models import Score, SharedPracticeVersion

from .conftest import auth, tempo_map
from .test_scores_logs_musicxml import _uploaded_score


def test_roles_tag_cas_and_immutable_playback(client: TestClient, ensemble: dict[str, Any]) -> None:
    owner, leader, member, outsider = (
        auth(ensemble[role]["accessToken"]) for role in ("owner", "leader", "member", "outsider")
    )
    rid = ensemble["repertoire"]["id"]
    score = _uploaded_score(client, ensemble)["id"]
    library = f"/api/scores/{score}/practice-versions"
    assert client.put(
        f"/api/repertoire/{rid}/tempomap",
        headers=leader,
        json={"expectedRevision": 0, "data": tempo_map(rid)},
    ).is_success
    body = {
        "requestId": str(uuid4()),
        "name": "연습",
        "tempoMapRevision": 1,
        "expectedMeasureMapId": None,
        "expectedMeasureMapRevision": 0,
        "startMeasure": 2,
        "practiceLoop": {"startMeasure": 2, "endMeasure": 4, "times": 3},
        "withCountIn": False,
        "withBeatClicks": False,
        "selectedPartIds": [],
        "practiceSpeedPercent": 75,
        "tags": ["  야간  ", "", "  ", "slow", "야간"],
    }
    for invalid in (["a" * 33], list("123456789"), ["broken\x00tag"], [None], "text"):
        assert client.post(library, headers=leader, json={**body, "tags": invalid}).status_code == 422
    saved = client.post(library, headers=owner, json=body)
    assert saved.status_code == 201, saved.text
    summary = saved.json()
    assert (summary["tags"], summary["tagRevision"]) == (["야간", "slow"], 1)
    assert client.post(library, headers=owner, json=body).json() == summary
    assert client.get(library, headers=member).json() == [summary]
    conflict = client.post(library, headers=owner, json={**body, "name": "Changed"})
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["code"] == "practice_request_changed"
    group = f"/api/groups/{ensemble['group']['id']}/practice-versions"
    matches = client.get(group, headers=member, params={"q": "#야간"}).json()["versions"]
    assert len(matches) == 1
    for field in ("startMeasure", "practiceLoop", "practiceSpeedPercent", "createdAt"):
        assert matches[0][field] == summary[field]
    version_path = f"{library}/{summary['id']}"
    before = client.get(version_path, headers=member).json()
    endpoint = version_path + "/tags"
    unchanged = {"tags": body["tags"], "expectedTagRevision": 1}
    assert client.put(endpoint, headers=owner, json=unchanged).json() == summary
    edit = {"tags": ["  금요일", "공연", "금요일"], "expectedTagRevision": 1}
    assert client.put(endpoint, json=edit).status_code == 401
    for denied in (member, outsider):
        assert client.put(endpoint, headers=denied, json=edit).status_code == 403
    other = _uploaded_score(client, ensemble)["id"]
    assert (
        client.put(
            f"/api/scores/{other}/practice-versions/{summary['id']}/tags", headers=leader, json=edit
        ).status_code
        == 404
    )
    for invalid in ({**edit, "tags": ["x" * 33]}, {**edit, "tempoMapRevision": 2}, {"tags": []}):
        assert client.put(endpoint, headers=leader, json=invalid).status_code == 422
    updated = client.put(endpoint, headers=leader, json=edit)
    assert updated.status_code == 200, updated.text
    assert updated.json() == {**summary, "tags": ["금요일", "공연"], "tagRevision": 2}
    assert client.post(library, headers=owner, json=body).json() == updated.json()
    assert client.put(endpoint, headers=owner, json=edit).status_code == 409
    assert client.get(version_path, headers=member).json() == {
        **before,
        "tags": ["금요일", "공연"],
        "tagRevision": 2,
    }
    assert client.get(library, headers=member).json() == [updated.json()]

    start = Barrier(2)

    def write(label: str) -> tuple[int, str]:
        start.wait(timeout=5)
        res = client.put(endpoint, headers=owner, json={"tags": [label], "expectedTagRevision": 2})
        return res.status_code, label

    with ThreadPoolExecutor(2) as pool:
        results = dict(pool.map(write, ("무대", "앙상블")))
    assert set(results) == {200, 409}
    winner = client.get(version_path, headers=member).json()
    assert (winner["tags"], winner["tagRevision"]) == ([results[200]], 3)
    assert (
        client.put(endpoint, headers=leader, json={"tags": [], "expectedTagRevision": 3}).json()["tags"] == []
    )


def test_group_tag_choices_rank_all_visible_versions_and_exact_filter_precedes_paging(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    member = auth(ensemble["member"]["accessToken"])
    outsider = auth(ensemble["outsider"]["accessToken"])
    path = f"/api/groups/{ensemble['group']['id']}/practice-versions"
    other_group = client.post("/api/groups", headers=outsider, json={"name": "Other ensemble"}).json()
    other_project = client.post(
        f"/api/groups/{other_group['id']}/projects", headers=outsider, json={"name": "Other project"}
    ).json()
    other_repertoire = client.post(
        f"/api/projects/{other_project['id']}/repertoire", headers=outsider, json={"title": "Other music"}
    ).json()
    foreign = _uploaded_score(client, {"leader": ensemble["outsider"], "repertoire": other_repertoire})["id"]
    ready = _uploaded_score(client, ensemble)["id"]
    hidden = _uploaded_score(client, ensemble)["id"]
    tags = [f"분류{i:02d}" for i in range(27)]
    db = client.app.state.database
    with db.session_factory() as session:
        hidden_score = session.get(Score, hidden)
        assert hidden_score
        hidden_score.upload_status = "pending"
        for score, name, labels in [(ready, f"합주 {i}", ["Beat", tag]) for i, tag in enumerate(tags)] + [
            (ready, "Final", ["beat", "50%_늘림"]),
            (foreign, "Other", ["다른 그룹"]),
            (hidden, "Hidden", ["비공개"]),
        ]:
            session.add(
                SharedPracticeVersion(
                    score_id=score,
                    id=str(uuid4()),
                    name=name,
                    tags=labels,
                    selected_part_ids=[],
                    with_count_in=False,
                    tempo_map_revision=1,
                    start_measure=1,
                )
            )
        session.commit()
    ranked = ["Beat", "50%_늘림", "beat", *tags[:21]]

    def search(**params: str) -> dict[str, Any]:
        response = client.get(path, headers=member, params=params)
        assert response.status_code == 200, response.text
        assert response.json()["availableTags"] == ranked
        return response.json()

    first = search(tag="Beat", q="합주", kind="part")
    second = search(tag="Beat", q="합주", kind="part", cursor=first["nextCursor"])
    assert len(first["versions"]) == 25 and len(second["versions"]) == 2 and not second["nextCursor"]
    assert len({v["id"] for v in first["versions"] + second["versions"]}) == 27
    assert search(tag="BEAT")["versions"] == search(tag="Beat", q="Final")["versions"] == []
    assert search(tag="비공개")["versions"] == search(tag="다른 그룹")["versions"] == []
    for term in ("50%", "%_", "늘림"):
        assert [v["name"] for v in search(q=term)["versions"]] == ["Final"]
    assert [v["name"] for v in search(tag="beat")["versions"]] == ["Final"]
    assert search(tag=tags[-1])["versions"][0]["tags"] == ["Beat", tags[-1]]
    assert search(q="does not exist")["versions"] == []
    for param in ("q", "tag"):
        assert client.get(path, headers=member, params={param: "bad\x00tag"}).status_code == 422
    other_path = f"/api/groups/{other_group['id']}/practice-versions"
    assert client.get(other_path, headers=member, params={"tag": "다른 그룹"}).status_code == 403
    assert client.get(other_path, headers=outsider).json()["availableTags"] == ["다른 그룹"]
