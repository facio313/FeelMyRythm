from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.models import Score, StorageDeletionJob
from app.routers import repertoire

from .conftest import auth, tempo_map
from .test_scores_logs_musicxml import _uploaded_score
from .test_websocket import _join, _recv_until

_XML = b'<score-partwise><part id="P1"><measure number="1"><note><rest/><duration>4</duration></note></measure></part></score-partwise>'


def test_unicode_and_xml_object_names_round_trip(client: TestClient, ensemble: dict[str, Any]) -> None:
    headers = auth(ensemble["leader"]["accessToken"])
    for name in [
        "하" * 83 + ".pdf",
        "하" * 85 + ".pdf",
        "🎺" * 110 + ".PDF",
        *["A" * (n - 4) + ".xml" for n in (179, 180, 181, 255)],
        "🎹" * 183 + ".mxl",
    ]:
        suffix = name[-4:].lower()
        media = {".xml": "text/xml", ".mxl": "application/zip", ".pdf": "application/pdf"}[suffix]
        result = _uploaded_score(client, ensemble, filename=name, payload=_XML, content_type=media)
        assert result["filename"] == name
        path = f"/api/scores/{result['id']}"
        link = client.get(f"{path}/download", headers=headers).json()["url"]
        assert client.get(link).content == _XML
        with client.app.state.database.session_factory() as db:
            score = db.get(Score, result["id"])
            assert score is not None
            final = score.storage_key
            assert final.isascii() and final.endswith(suffix)
            assert len(final.rsplit("/", 1)[-1]) <= 32
        assert client.delete(path, headers=headers).status_code == 204
        with client.app.state.database.session_factory() as db:
            assert db.scalar(select(StorageDeletionJob).where(StorageDeletionJob.storage_key == final))
        client.app.state.storage.delete(final)
        assert not client.app.state.storage.exists(final, len(_XML))


def test_missing_legacy_object_with_unrepresentable_name_can_be_cleaned(client: TestClient) -> None:
    storage = client.app.state.storage
    sibling = storage.resolve_key("scores/fixture/part/retain.pdf")
    sibling.parent.mkdir(parents=True, exist_ok=True)
    sibling.write_bytes(b"unchanged")
    storage.delete("scores/fixture/part/" + "🎺" * 160 + ".pdf")
    assert sibling.read_bytes() == b"unchanged"


def test_local_publication_and_xml_draft_do_not_block_event_loop(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = client.app.state.storage
    calls = []

    def check_worker(fn: Any) -> Any:
        def run(*args: Any, **kwargs: Any) -> Any:
            with pytest.raises(RuntimeError, match="no running event loop"):
                asyncio.get_running_loop()
            calls.append(fn.__name__)
            return fn(*args, **kwargs)

        return run

    monkeypatch.setattr(storage, "publish_temporary_upload", check_worker(storage.publish_temporary_upload))
    monkeypatch.setattr(repertoire, "parse_musicxml_draft", check_worker(repertoire.parse_musicxml_draft))
    _uploaded_score(client, ensemble)
    path = f"/api/repertoire/{ensemble['repertoire']['id']}/musicxml/draft"
    response = client.post(
        path, headers=auth(ensemble["leader"]["accessToken"]), files={"file": ("파트.xml", _XML, "text/xml")}
    )
    assert response.status_code == 200, response.text
    assert calls == ["publish_temporary_upload", "parse_musicxml_draft"]


@pytest.mark.parametrize("operation", ["storage", "parser"])
def test_clock_pong_is_delivered_while_score_work_is_stalled(
    client: TestClient, ensemble: dict[str, Any], monkeypatch: pytest.MonkeyPatch, operation: str
) -> None:
    rep = ensemble["repertoire"]["id"]
    leader = ensemble["leader"]["accessToken"]
    headers = auth(leader)
    saved = client.put(
        f"/api/repertoire/{rep}/tempomap",
        headers=headers,
        json={"expectedRevision": 0, "data": tempo_map(rep)},
    )
    assert saved.status_code == 200, saved.text
    room = client.post("/api/rooms", headers=headers, json={"repertoireId": rep})
    assert room.status_code == 201, room.text
    room_id = room.json()["roomId"]
    entered, release = Event(), Event()
    target, method = (
        (client.app.state.storage, "publish_temporary_upload")
        if operation == "storage"
        else (repertoire, "parse_musicxml_draft")
    )
    original = getattr(target, method)

    def delayed(*args: Any, **kwargs: Any) -> Any:
        entered.set()
        assert release.wait(10), "realtime clock stalled behind the score worker"
        return original(*args, **kwargs)

    monkeypatch.setattr(target, method, delayed)

    def submit() -> None:
        if operation == "storage":
            _uploaded_score(client, ensemble)
        else:
            response = client.post(
                f"/api/repertoire/{rep}/musicxml/draft",
                headers=headers,
                files={"file": ("part.xml", _XML, "text/xml")},
            )
            assert response.status_code == 200, response.text

    with (
        client.websocket_connect(f"/ws/rooms/{room_id}?clock=4") as ws,
        ThreadPoolExecutor(max_workers=1) as pool,
    ):
        _join(ws, room_id, leader)
        upload = pool.submit(submit)
        try:
            assert entered.wait(10)
            ws.send_json({"type": "PING", "requestId": "while-busy", "payload": {"t0": 42}})
            pong = _recv_until(ws, "PONG")
            assert pong["requestId"] == "while-busy" and pong["payload"]["t0"] == 42
            assert not upload.done()
        finally:
            release.set()
        upload.result(timeout=10)


@pytest.mark.parametrize("filename", ["part.xml", "연주 파트.xml"])
def test_draft_limit_counts_file_bytes_only(
    client: TestClient, ensemble: dict[str, Any], filename: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    limit = len(_XML) + 1
    monkeypatch.setattr(client.app.state.settings, "max_upload_bytes", limit)
    path = f"/api/repertoire/{ensemble['repertoire']['id']}/musicxml/draft"
    for padding, status in [(0, 200), (1, 200), (2, 413)]:
        response = client.post(
            path,
            headers=auth(ensemble["leader"]["accessToken"]),
            files={"file": (filename, _XML + b" " * padding, "text/xml")},
        )
        assert response.status_code == status, response.text
        if status == 413:
            assert response.json()["detail"]["maxUploadBytes"] == limit
