from __future__ import annotations

import os
import sqlite3
from contextlib import closing
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, load_settings
from app.main import create_app
from scripts.dev_database import (
    DATA,
    SetupError,
    copy_database,
    head,
    init_settings,
    prepare_database,
    revision_at,
)

from .conftest import FakeMailSender, auth, ensemble, tempo_map
from .test_scores_logs_musicxml import _uploaded_score


@pytest.fixture(autouse=True)
def local_settings_only(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    # Never let a developer's shell provide a database, mail relay, or upload location.
    monkeypatch.chdir(tmp_path)
    for key in os.environ.copy():
        if key.upper().startswith("FMR_"):
            monkeypatch.delenv(key)


def test_local_setup_is_exclusive_and_migrates_the_exact_server_file(tmp_path: Path) -> None:
    init_settings()
    config = Path(".env")
    initial = config.read_bytes() + b"# keep this local customization\n"
    config.write_bytes(initial)
    init_settings()
    assert config.read_bytes() == initial
    settings = load_settings()
    assert (settings.environment, settings.portfolio_branch, settings.portfolio_auth_mode) == (
        "development",
        "dev",
        "local",
    )
    assert not settings.auto_create_schema and settings.storage_backend == "local"
    assert not settings.omr_enabled and not settings.smtp_host and not settings.redis_url
    assert settings.local_uploads_dir == DATA / "local/uploads"
    with pytest.raises(SetupError, match="dev:db migrate"):
        prepare_database(settings, migrate=False)
    assert not list(tmp_path.rglob("*.db"))
    prepare_database(settings, migrate=True)
    prepare_database(settings, migrate=False)
    prepare_database(settings, migrate=True)
    db = DATA / "local/dev.db"
    assert revision_at(db) == head()
    assert list(tmp_path.rglob("*.db")) == [db.resolve()]
    with TestClient(create_app(settings, mail_sender=FakeMailSender())) as client:
        engine = client.app.state.database.engine
        assert Path(engine.url.database).resolve() == db.resolve()
        assert client.get("/api/health").is_success
    with pytest.raises(SetupError, match="Alembic history"):
        copy_database(db, settings.local_uploads_dir)
    assert not list(DATA.glob("copy-*"))


def test_legacy_copy_upgrades_pitch_without_writing_source_and_reopens_the_file(
    tmp_path: Path, settings: Settings
) -> None:
    sender = FakeMailSender()
    with TestClient(create_app(settings, mail_sender=sender)) as client:
        users = ensemble.__wrapped__(client)
        leader = auth(users["leader"]["accessToken"])
        score = _uploaded_score(client, users)["id"]
        library = f"/api/scores/{score}/practice-versions"
        rid = users["repertoire"]["id"]
        assert client.put(
            f"/api/repertoire/{rid}/tempomap",
            headers=leader,
            json={"expectedRevision": 0, "data": tempo_map(rid)},
        ).is_success
        version = client.post(
            library,
            headers=leader,
            json={
                "name": "Part A",
                "tempoMapRevision": 1,
                "expectedMeasureMapId": None,
                "expectedMeasureMapRevision": 0,
                "startMeasure": 2,
                "withCountIn": False,
                "selectedPartIds": [],
                "practiceSpeedPercent": 75,
                "tags": ["slow"],
            },
        )
        assert version.is_success
        version_id = version.json()["id"]
    db = tmp_path / "test.db"
    uploads = settings.local_uploads_dir
    with closing(sqlite3.connect(db)) as conn:
        conn.execute("ALTER TABLE shared_practice_versions DROP COLUMN concert_a_hz")
        conn.execute("ALTER TABLE todos DROP COLUMN legacy_assignee")
        conn.commit()
    before = db.read_bytes()
    original_files = {f: f.read_bytes() for f in uploads.rglob("*") if f.is_file()}
    with pytest.raises(SetupError, match="dev:db copy"):
        prepare_database(settings, migrate=False)
    managed = settings.model_copy(update={"auto_create_schema": False})
    with pytest.raises(SetupError, match="dev:db copy"):
        prepare_database(managed, migrate=True)

    folder = copy_database(db, uploads)
    new_db = folder / "dev.db"
    assert revision_at(new_db) == head()
    restored = managed.model_copy(
        update={
            "database_url": "sqlite:///" + str(new_db),
            "local_uploads_dir": folder / "uploads",
        }
    )
    prepare_database(restored, migrate=False)
    with TestClient(create_app(restored, mail_sender=sender)) as client:
        result = client.get(f"{library}/{version_id}", headers=leader)
        assert result.is_success
        body = result.json()
        assert body["name"] == "Part A" and body["tags"] == ["slow"]
        assert body["concertAHz"] == 440 and body["practiceSpeedPercent"] == 75
        download = client.get(f"/api/scores/{score}/download", headers=leader)
        assert client.get(download.json()["url"]).content == b"%PDF-1.7\nscore-data"
    assert db.read_bytes() == before
    assert {f: f.read_bytes() for f in uploads.rglob("*") if f.is_file()} == original_files
    assert all(not (folder / "uploads" / f.relative_to(uploads)).samefile(f) for f in original_files)
    empty = tmp_path / "empty"
    empty.mkdir()
    with pytest.raises(SetupError, match="incomplete score"):
        copy_database(db, empty)
    assert list(DATA.glob("copy-*")) == [folder]
    assert db.read_bytes() == before


def test_unsupported_database_and_live_journal_are_not_mutated(
    tmp_path: Path,
) -> None:
    uploads = tmp_path / "uploads"
    uploads.mkdir()
    source = tmp_path / "old.db"
    with closing(sqlite3.connect(source)) as db:
        db.execute("CREATE TABLE earlier_version (item TEXT)")
    unchanged = source.read_bytes()
    with pytest.raises(SetupError, match="Table sets"):
        copy_database(source, uploads)
    journal = tmp_path / "old.db-wal"
    journal.write_bytes(b"busy")
    with pytest.raises(SetupError, match="close the database"):
        copy_database(source, uploads)
    assert source.read_bytes() == unchanged and journal.read_bytes() == b"busy"
    assert not list(DATA.glob("copy-*"))


@pytest.mark.repository_contract
@pytest.mark.parametrize("port", (5173, 5175))
def test_dev_signup_and_direct_score_transfer_return_to_the_right_web_origin(
    monkeypatch: pytest.MonkeyPatch, port: int
) -> None:
    if port == 5173:
        init_settings()
    else:
        compose = (Path(__file__).resolve().parents[3] / "docker-compose.yml").read_text()
        environment = compose.split("    environment:", 1)[1].split("    ports:", 1)[0]
        for key in ("FMR_WEB_APP_BASE_URL", "FMR_PUBLIC_API_BASE_URL", "FMR_CORS_ORIGINS"):
            value = environment.split(f"      {key}: ", 1)[1].splitlines()[0].strip("'")
            monkeypatch.setenv(key, value)
    origin = f"http://localhost:{port}"
    local = load_settings()
    if not local.auto_create_schema:
        prepare_database(local, migrate=True)
    sender = FakeMailSender()
    with TestClient(create_app(local, mail_sender=sender)) as client:
        users = ensemble.__wrapped__(client)
        assert all(m.verification_url.startswith(origin + "/feelmyrythm/login#") for m in sender.messages)
        leader = auth(users["leader"]["accessToken"])
        rid = users["repertoire"]["id"]
        data = b"%PDF-1.7\nlocal"
        response = client.post(
            f"/api/repertoire/{rid}/scores/presign",
            headers=leader,
            json={
                "filename": "test.pdf",
                "kind": "part",
                "contentType": "application/pdf",
                "sizeBytes": len(data),
            },
        )
        assert response.status_code == 201
        target = response.json()
        url = target["uploadUrl"]
        assert urlsplit(url).netloc == "localhost:8000"
        headers = {"Origin": origin}
        preflight = client.options(
            url,
            headers={
                **headers,
                "Access-Control-Request-Method": "PUT",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        assert preflight.is_success and preflight.headers["access-control-allow-origin"] == origin
        upload = client.put(url, content=data, headers={**target["headers"], **headers})
        assert upload.status_code == 204 and upload.headers["access-control-allow-origin"] == origin
        score = f"/api/scores/{target['scoreId']}"
        assert client.post(f"{score}/complete", headers=leader, json={"sizeBytes": len(data)}).is_success
        result = client.get(f"{score}/download", headers=leader)
        download = client.get(result.json()["url"], headers=headers)
        assert download.content == data and download.headers["access-control-allow-origin"] == origin
