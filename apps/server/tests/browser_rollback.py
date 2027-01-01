"""Start either side of a dev-only rollback drill on a private SQLite copy."""

from __future__ import annotations

import json
import os
import socket
import sys
from pathlib import Path

import uvicorn
from alembic.config import Config
from alembic.script import ScriptDirectory
from fastapi.responses import FileResponse
from starlette.types import Receive, Scope, Send

from alembic import command


def main() -> None:
    if (
        os.environ.get("PORTFOLIO_BRANCH") != "dev"
        or os.environ.get("PORTFOLIO_AUTH_MODE") != "local"
        or sys.stdin.isatty()
        or sys.stdout.isatty()
        or not Path.cwd().name.startswith("fmr-web-recovery-")
    ):
        raise SystemExit("Run the dev/local browser rollback runner.")
    request = json.load(sys.stdin)
    old = Path(request["previous"]).resolve() / "apps"
    current = Path(__file__).resolve().parents[2]
    web = old / "web" / "dist"
    server = (old if request["initial"] else current) / "server"
    if old == current or not (web / "index.html").is_file() or not (server / "alembic.ini").is_file():
        raise SystemExit("A separate trusted previous dev checkout and browser build are required.")

    # Both generations read the same private local database and session signing key.
    # No deployment, mail, bucket, or database configuration is inherited.
    for key in os.environ.copy():
        if key.upper().startswith("FMR_"):
            del os.environ[key]
    with socket.socket() as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind(("127.0.0.1", request["port"]))
        sock.listen(32)
        base = f"http://127.0.0.1:{sock.getsockname()[1]}/feelmyrythm"
        os.environ.update(
            FMR_ENVIRONMENT="test",
            FMR_DATABASE_URL="sqlite:///drill.db",
            FMR_AUTO_CREATE_SCHEMA="false",
            FMR_LOCAL_UPLOADS_DIR="./uploads",
            FMR_STORAGE_BACKEND="local",
            FMR_STORAGE_WORKER_ENABLED="false",
            FMR_OMR_ENABLED="false",
            FMR_PUBLIC_API_BASE_URL=base,
            FMR_WEB_APP_BASE_URL=base,
            FMR_JWT_SECRET=request["secret"],
        )
        sys.path.insert(0, str(server))
        from app.config import load_settings
        from app.db import Database
        from app.main import create_app
        from app.models import User, utcnow
        from app.security import create_token_pair
        from app.serializers import user_out

        settings = load_settings()
        config = Config(str(server / "alembic.ini"))
        config.set_main_option("script_location", str(server / "alembic").replace("%", "%%"))
        command.upgrade(config, "head")
        revision = ScriptDirectory.from_config(config).get_current_head()
        session = None
        if request["initial"]:
            database = Database(settings.database_url)
            with database.session_factory() as db:
                user = User(email="rollback@example.com", display_name="Test", email_verified_at=utcnow())
                db.add(user)
                db.flush()
                access, refresh, expires = create_token_pair(db, settings, user)
                db.commit()
                session = {
                    "user": user_out(user).model_dump(by_alias=True, mode="json"),
                    "tokens": {
                        "accessToken": access,
                        "refreshToken": refresh,
                        "expiresIn": expires,
                        "tokenType": "bearer",
                    },
                }
            database.dispose()
        app = create_app(settings)

        @app.get("/{asset:path}", include_in_schema=False)
        def previous_browser(asset: str) -> FileResponse:
            file = (web / asset).resolve()
            return FileResponse(file if file.is_relative_to(web) and file.is_file() else web / "index.html")

        async def prefix(scope: Scope, receive: Receive, send: Send) -> None:
            if scope["type"] in {"http", "websocket"} and scope["path"].startswith("/feelmyrythm/"):
                path = scope["path"][len("/feelmyrythm") :]
                scope = {**scope, "path": path, "raw_path": path.encode()}
            await app(scope, receive, send)

        api = uvicorn.Server(uvicorn.Config(prefix, log_level="critical", access_log=False))
        # stdio is a private pipe. Never write this message to a test report or trace.
        print(json.dumps({"base": base, "session": session, "revision": revision}), flush=True)
        api.run(sockets=[sock])


if __name__ == "__main__":
    main()
