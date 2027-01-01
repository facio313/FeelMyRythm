"""Loopback fixture for the browser mail journey. Never runs in the application."""

from __future__ import annotations

import json
import os
import socket
import sys
import tempfile
from pathlib import Path

import uvicorn
from fastapi.responses import FileResponse
from starlette.types import Receive, Scope, Send

from app.mailer import EmailVerificationMessage, PasswordResetMessage
from app.main import create_app

from .conftest import FakeGoogleVerifier, FakeMailSender, settings


def main() -> None:
    if os.environ.get("FMR_BROWSER_TEST_PIPE") != "1" or sys.stdin.isatty() or sys.stdout.isatty():
        raise SystemExit("Use the browser test runner.")
    web = Path(__file__).resolve().parents[2] / "web" / "dist"
    if not (web / "index.html").is_file():
        raise SystemExit("Build the dev browser assets before running the mail journey.")

    # Private subprocess pipe only. No HTTP inbox, mail provider, access log or persistent tokens.
    class Inbox(FakeMailSender):
        def send_email_verification(self, message: EmailVerificationMessage) -> None:
            send_event("registration", message.verification_url)

        def send_password_reset(self, message: PasswordResetMessage) -> None:
            send_event("reset", message.reset_url)

    def send_event(kind: str, value: str) -> None:
        sys.stdout.write(json.dumps({"kind": kind, "value": value}) + "\n")
        sys.stdout.flush()

    with tempfile.TemporaryDirectory(prefix="fmr-mail-") as workspace, socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen(32)
        base = f"http://127.0.0.1:{sock.getsockname()[1]}/feelmyrythm"
        cfg = settings.__wrapped__(Path(workspace)).model_copy(
            update={
                "web_app_base_url": base,
                "public_api_base_url": base,
                "email_verification_resend_seconds": 1,
                "password_reset_request_seconds": 1,
            }
        )
        application = create_app(cfg, google_verifier=FakeGoogleVerifier(), mail_sender=Inbox())

        @application.get("/{asset:path}", include_in_schema=False)
        def static_asset(asset: str) -> FileResponse:
            file = (web / asset).resolve()
            return FileResponse(file if file.is_relative_to(web) and file.is_file() else web / "index.html")

        async def prefix(scope: Scope, receive: Receive, send: Send) -> None:
            if scope["type"] in {"http", "websocket"} and scope["path"].startswith("/feelmyrythm/"):
                path = scope["path"][len("/feelmyrythm") :]
                scope = {**scope, "path": path, "raw_path": path.encode()}
            await application(scope, receive, send)

        server = uvicorn.Server(uvicorn.Config(prefix, log_level="error", access_log=False))
        send_event("ready", base)
        server.run(sockets=[sock])


if __name__ == "__main__":
    main()
