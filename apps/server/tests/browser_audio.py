"""Local rehearsal for the click-probe runner. Credentials only cross a private pipe."""

from __future__ import annotations

import asyncio
import json
import os
import socket
import sys
import tempfile
from pathlib import Path

import uvicorn
from fastapi.responses import FileResponse
from fastapi.testclient import TestClient
from starlette.types import Message, Receive, Scope, Send

from app.main import create_app

from .conftest import (
    FIXTURE_PASSWORD,
    FakeGoogleVerifier,
    FakeMailSender,
    auth,
    ensemble,
    settings,
    tempo_map,
)


def main() -> None:
    if (
        os.environ.get("FMR_BROWSER_TEST_PIPE") != "1"
        or os.environ.get("PORTFOLIO_BRANCH") != "dev"
        or os.environ.get("PORTFOLIO_AUTH_MODE") != "local"
        or sys.stdin.isatty()
        or sys.stdout.isatty()
        or sys.argv[1:] not in (["stop"], ["baseline"], ["stall"], ["score"])
    ):
        raise SystemExit("Use a dev/local browser rehearsal runner.")
    stop = sys.argv[1] == "stop"
    web = (Path(__file__).resolve().parents[2] / "web" / "dist").resolve()
    if not (web / "index.html").is_file():
        raise SystemExit("Build the local browser assets first.")
    with tempfile.TemporaryDirectory(prefix="fmr-room-") as temp, socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen(32)
        port = sock.getsockname()[1]
        base = f"http://127.0.0.1:{port}/feelmyrythm"
        cfg = settings.__wrapped__(Path(temp)).model_copy(
            update={
                "room_ttl_seconds": 5400,
                "room_lead_time_ms": 3000,
                "access_token_minutes": 60,
                "web_app_base_url": base,
                "public_api_base_url": base,
            }
        )
        with TestClient(
            create_app(cfg, google_verifier=FakeGoogleVerifier(), mail_sender=FakeMailSender())
        ) as client:
            group = ensemble.__wrapped__(client)
            song = group["repertoire"]["id"]
            tempo = tempo_map(song, total_measures=2048)
            tempo["sections"][0]["bpm"] = 120
            headers = auth(group["leader"]["accessToken"])
            saved = client.put(
                f"/api/repertoire/{song}/tempomap",
                headers=headers,
                json={"expectedRevision": 0, "data": tempo},
            )
            if saved.status_code != 200:
                raise RuntimeError("Rehearsal fixture could not build the tempo map")
        app = create_app(cfg, google_verifier=FakeGoogleVerifier(), mail_sender=FakeMailSender())

        @app.get("/{asset:path}", include_in_schema=False)
        def static_asset(asset: str) -> FileResponse:
            src = (web / asset).resolve()
            return FileResponse(src if src.is_relative_to(web) and src.is_file() else web / "index.html")

        connections = 0

        async def prefix(scope: Scope, receive: Receive, send: Send) -> None:
            nonlocal connections
            if scope["type"] in ("http", "websocket") and scope["path"].startswith("/feelmyrythm/"):
                path = scope["path"][len("/feelmyrythm") :]
                scope = {**scope, "path": path, "raw_path": path.encode()}
            if not (stop and scope["type"] == "websocket" and scope["path"].startswith("/ws/rooms/")):
                return await app(scope, receive, send)
            lag = (0, 0.085, 0.315)[connections % 3]
            connections += 1

            async def delayed(message: Message) -> None:
                if message["type"] == "websocket.send":
                    event = json.loads(message.get("text") or "{}")
                    if event.get("type") == "TRANSPORT" and event["payload"].get("status") == "stopped":
                        await asyncio.sleep(lag)
                await send(message)

            await app(scope, receive, delayed)

        roles = ("leader", "member", "owner") if stop or sys.argv[1] == "score" else ("leader", "member")
        payload = {"port": port, "song": song, "accounts": [group[role] for role in roles]}
        if sys.argv[1] == "score":
            payload["fixturePassword"] = FIXTURE_PASSWORD
        print(json.dumps(payload), flush=True)
        server = uvicorn.Server(uvicorn.Config(prefix, log_level="error", access_log=False))
        server.run(sockets=[sock])


if __name__ == "__main__":
    main()
