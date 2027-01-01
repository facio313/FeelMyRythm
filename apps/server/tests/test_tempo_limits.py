from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select

from app.models import TempoMapRevision
from app.schemas import TempoMapWrite

from .conftest import auth, tempo_map


@pytest.mark.parametrize(
    "case", ["tempo", "meter", "times", "both", "duplicate", "fine", "coda", "visits", "clicks"]
)
def test_edit_and_playback_guards(case: str) -> None:
    data = tempo_map("piece", total_measures=20000 if case == "clicks" else 32)
    section = data["sections"][0]
    ds = {"type": "ds", "atMeasure": 8, "segnoMeasure": 5}
    coda = {"type": "coda", "toCodaMeasure": 2, "codaMeasure": 9}
    if case == "tempo":
        section["bpm"] = 401
    elif case == "meter":
        section["timeSignature"]["num"] = 33
    elif case == "times":
        data["jumps"] = [{"type": "repeat", "startMeasure": 1, "endMeasure": 2, "times": 9}]
    elif case == "both":
        data["jumps"] = [dict(ds, alFine=6, alCoda=True), coda]
    elif case == "duplicate":
        data["jumps"] = [ds, {"type": "dc", "atMeasure": 8}]
    elif case == "fine":
        data["jumps"] = [dict(ds, alFine=2)]
    elif case == "coda":
        data["jumps"] = [dict(ds, alCoda=True), coda]
    elif case == "visits":
        data["jumps"] = [
            {"type": "repeat", "startMeasure": 1, "endMeasure": i, "times": 8} for i in range(28, 33)
        ]
    elif case == "clicks":
        section["subdivision"] = 4
    with pytest.raises(ValidationError):
        TempoMapWrite.model_validate({"expectedRevision": 0, "data": data})


@pytest.mark.parametrize("field,low,high", [("bpm", 20, 400), ("numerator", 1, 32), ("times", 1, 8)])
def test_edited_map_limits_match_the_editor(field: str, low: int, high: int) -> None:
    for value in (low - 1, low, low + 1, high - 1, high, high + 1):
        data = tempo_map("piece")
        first = data["sections"][0]
        if field == "bpm":
            first["bpm"] = value
        elif field == "numerator":
            first["timeSignature"]["num"] = value
        else:
            data["jumps"] = [{"type": "repeat", "startMeasure": 1, "endMeasure": 3, "times": value}]
        request = {"expectedRevision": 0, "data": data}
        if low <= value <= high:
            TempoMapWrite.model_validate(request)
        else:
            with pytest.raises(ValidationError):
                TempoMapWrite.model_validate(request)


def test_legacy_map_requires_explicit_recovery_and_preserves_previous_rows(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    rid = ensemble["repertoire"]["id"]
    leader = ensemble["leader"]
    headers = auth(leader["accessToken"])
    path = f"/api/repertoire/{rid}/tempomap"
    complete = tempo_map(rid, 1)
    complete["segments"] = complete.pop("sections")
    with client.app.state.database.session_factory() as db:
        for revision, payload in ((1, complete), (2, {"segments": []})):
            db.add(
                TempoMapRevision(
                    repertoire_id=rid, revision=revision, data=payload, created_by_id=leader["user"]["id"]
                )
            )
        db.commit()
    old = client.get(path + "/revisions/1", headers=headers)
    assert old.status_code == 200
    assert old.json()["data"]["sections"][0]["bpm"] == 100
    # Read and room creation must use the same validated legacy segment conversion.
    room = client.post("/api/rooms", headers=headers, json={"repertoireId": rid, "tempoMapRevision": 1})
    assert room.status_code == 201
    assert room.json()["tempoMapRevision"] == 1
    joined = client.get(f"/api/rooms/{room.json()['roomId']}", headers=headers)
    assert joined.status_code == 200
    assert joined.json()["tempoMapRevision"] == 1
    assert client.get(path, headers=auth(ensemble["outsider"]["accessToken"])).status_code == 403
    for response in [
        client.get(path, headers=headers),
        client.post("/api/rooms", headers=headers, json={"repertoireId": rid}),
    ]:
        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "tempo_map_recovery_required"
        assert response.json()["detail"]["actualRevision"] == 2
    assert (
        client.put(path, headers=headers, json={"expectedRevision": 0, "data": tempo_map(rid)}).status_code
        == 409
    )
    saved = client.put(
        path, headers=headers, json={"expectedRevision": 2, "data": tempo_map(rid, revision=2)}
    )
    assert saved.status_code == 200
    assert saved.json()["revision"] == 3
    assert client.get(path, headers=headers).json()["revision"] == 3
    assert client.post("/api/rooms", headers=headers, json={"repertoireId": rid}).status_code == 201
    with client.app.state.database.session_factory() as db:
        old_rows = db.scalars(
            select(TempoMapRevision)
            .where(TempoMapRevision.repertoire_id == rid)
            .order_by(TempoMapRevision.revision)
        ).all()
        assert old_rows[0].data == complete
        assert old_rows[1].data == {"segments": []}
