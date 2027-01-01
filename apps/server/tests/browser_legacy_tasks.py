"""Run the legacy assignment browser exercise on a disposable local PostgreSQL database."""

from __future__ import annotations

import json
import os
import signal
import socket
import sys
import tempfile
from pathlib import Path
from secrets import token_urlsafe

import uvicorn
from alembic.config import Config
from fastapi.responses import FileResponse
from sqlalchemy import create_engine, text
from starlette.types import Receive, Scope, Send

from alembic import command
from app.config import load_settings
from app.db import Database
from app.main import create_app
from app.models import User, utcnow
from app.security import create_token_pair
from app.serializers import user_out

from .conftest import FakeGoogleVerifier, FakeMailSender
from .test_postgres_migration import (
    _create_legacy_database,
    _drop_temporary_database,
    _seed_pre_alembic_schema,
)


def seed_tasks(url: str) -> None:
    _seed_pre_alembic_schema(url)
    engine = create_engine(url)
    try:
        with engine.begin() as db:
            for uid, name in (("left", "Duplicate"), ("right", "Duplicate"), ("next", "Next member")):
                db.execute(
                    text("INSERT INTO users VALUES (:uid, :email, 'disabled', :label, CURRENT_TIMESTAMP)"),
                    {"uid": uid, "email": f"{uid}@example.com", "label": name},
                )
                db.execute(
                    text("INSERT INTO group_members SELECT id, :uid, 'member' FROM groups"), {"uid": uid}
                )
            for key, old in (("ambiguous", "Duplicate"), ("missing", "Former member"), ("blank", " ")):
                db.execute(
                    text("INSERT INTO todos SELECT :id, id, :content, :label, false FROM repertoire_items"),
                    {"id": key, "content": f"Task {key}", "label": old},
                )
    finally:
        engine.dispose()


def serve(url: str, web: Path) -> None:
    with tempfile.TemporaryDirectory(prefix="fmr-legacy-assignments-") as temp, socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen(32)
        base = f"http://127.0.0.1:{sock.getsockname()[1]}/feelmyrythm"
        os.environ.update(
            FMR_DATABASE_URL=url,
            FMR_ENVIRONMENT="test",
            FMR_LOCAL_UPLOADS_DIR=str(Path(temp) / "uploads"),
            FMR_AUTO_CREATE_SCHEMA="false",
            FMR_JWT_SECRET=token_urlsafe(48),
            FMR_STORAGE_BACKEND="local",
            FMR_STORAGE_WORKER_ENABLED="false",
            FMR_OMR_ENABLED="false",
            FMR_PUBLIC_API_BASE_URL=base,
            FMR_WEB_APP_BASE_URL=base,
        )
        command.upgrade(Config("alembic.ini"), "head")
        cfg = load_settings()
        database = Database(url)
        try:
            with database.session_factory() as db:
                sessions = {}
                for key, uid in (("owner", "u" * 32), ("member", "next")):
                    user = db.get_one(User, uid)
                    user.email_verified_at = utcnow()
                    access, refresh, expires = create_token_pair(db, cfg, user)
                    sessions[key] = {
                        "user": user_out(user).model_dump(by_alias=True, mode="json"),
                        "tokens": {
                            "accessToken": access,
                            "refreshToken": refresh,
                            "expiresIn": expires,
                            "tokenType": "bearer",
                        },
                    }
                head = db.scalar(text("SELECT version_num FROM alembic_version"))
                version = db.scalar(text("SHOW server_version_num"))
                db.commit()
        finally:
            database.dispose()
        app = create_app(cfg, google_verifier=FakeGoogleVerifier(), mail_sender=FakeMailSender())

        @app.get("/{asset:path}", include_in_schema=False)
        def browser_asset(asset: str) -> FileResponse:
            file = (web / asset).resolve()
            return FileResponse(file if file.is_relative_to(web) and file.is_file() else web / "index.html")

        async def prefix(scope: Scope, receive: Receive, send: Send) -> None:
            if scope["type"] in {"http", "websocket"} and scope["path"].startswith("/feelmyrythm/"):
                path = scope["path"][len("/feelmyrythm") :]
                scope = {**scope, "path": path, "raw_path": path.encode()}
            await app(scope, receive, send)

        server = uvicorn.Server(uvicorn.Config(prefix, log_level="critical", access_log=False))
        # Only the browser process receives the disposable sessions, over the private pipe.
        print(json.dumps({"base": base + "/", "sessions": sessions, "head": head, "pg": version}), flush=True)
        server.run(sockets=[sock])


def main() -> None:
    directory = Path(os.environ.get("PGHOST", ""))
    port = os.environ.get("PGPORT", "")
    web = (Path(__file__).resolve().parents[2] / "web" / "dist").resolve()
    if (
        os.environ.get("FMR_BROWSER_TEST_PIPE") != "1"
        or os.environ.get("PORTFOLIO_BRANCH") != "dev"
        or os.environ.get("PORTFOLIO_AUTH_MODE") != "local"
        or sys.stdin.isatty()
        or sys.stdout.isatty()
        or Path(".env").exists()
        or not directory.is_absolute()
        or "," in str(directory)
        or not port.isdecimal()
        or not (directory / f".s.PGSQL.{port}").is_socket()
        or not (web / "index.html").is_file()
    ):
        raise SystemExit("Use the dev/local browser runner with a local PostgreSQL test socket.")

    def shutdown(_signum: int, _frame: object) -> None:
        # Uvicorn restores the original handler when it has drained HTTP connections.
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, shutdown)
    admin = "postgresql+psycopg:///postgres"
    url, database_name = _create_legacy_database(admin)
    try:
        seed_tasks(url)
        serve(url, web)
    finally:
        _drop_temporary_database(admin, database_name)


if __name__ == "__main__":
    main()
