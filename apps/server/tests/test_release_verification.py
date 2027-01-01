from __future__ import annotations

import json
import runpy
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
import uvicorn

from app.config import Settings
from app.main import create_app
from scripts.verify_release import verify

from .conftest import FakeGoogleVerifier, FakeMailSender
from .test_auth import SSO_EDGE_SECRET, managed_sso_settings

REVISION = "a" * 40


def test_verify_the_shell_and_every_entry_even_when_the_proxy_returns_success() -> None:
    mode = "ok"

    class Proxy(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            pass

        def do_GET(self) -> None:
            self.send_response(200)
            if self.path.endswith("/api/health"):
                self.send_header("X-FMR-Revision", "b" * 40 if mode == "old-server" else REVISION)
                kind = "application/json"
                data = json.dumps({"ok": mode != "bad-health"})
            elif self.path.endswith("/feelmyrythm/"):
                kind = "text/html"
                version = "b" * 40 if mode == "old-web" else REVISION
                data = f'<meta name="fmr-revision" content="{version}"><div id="root"></div>'
                if mode != "no-entry":
                    data += '<script type="module" src="/feelmyrythm/assets/app.js"></script>'
                data += '<link rel="stylesheet" href="/feelmyrythm/assets/main.css">'
            elif self.path.endswith(".js"):
                kind = "text/html" if mode == "missing-js" else "text/javascript"
                data = "<html>fallback</html>" if mode in {"missing-js", "html-in-js"} else "void 0"
            else:
                kind = "text/css"
                data = "" if mode == "empty-css" else "html{}"
            self.send_header("Content-Type", kind)
            self.end_headers()
            self.wfile.write(data.encode())

    with ThreadingHTTPServer(("127.0.0.1", 0), Proxy) as proxy:
        thread = threading.Thread(target=proxy.serve_forever, daemon=True)
        thread.start()
        try:
            origin = f"http://127.0.0.1:{proxy.server_port}"
            assert verify(origin, REVISION) == {
                "webRevision": REVISION,
                "apiRevision": REVISION,
                "assetsChecked": 2,
            }
            for variant in (
                "old-web",
                "old-server",
                "missing-js",
                "html-in-js",
                "no-entry",
                "bad-health",
                "empty-css",
            ):
                mode = variant
                with pytest.raises(ValueError):
                    verify(origin, REVISION)
        finally:
            proxy.shutdown()
            thread.join(5)


@pytest.mark.repository_contract
def test_disposable_managed_runtime_probe(settings: Settings) -> None:
    check = Path(__file__).resolve().parents[3] / ".github/scripts/smoke-managed-api.py"
    exercise = runpy.run_path(str(check))["exercise"]
    limited = managed_sso_settings(settings).model_copy(
        update={"public_api_base_url": "http://testserver/feelmyrythm"}
    )
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen(8)

        def start() -> tuple[uvicorn.Server, threading.Thread]:
            app = create_app(limited, google_verifier=FakeGoogleVerifier(), mail_sender=FakeMailSender())

            async def prefixed(scope: dict[str, Any], receive: Any, send: Any) -> None:
                if scope["type"] == "http":
                    assert scope["path"].startswith("/feelmyrythm/api/")
                    path = scope["path"].removeprefix("/feelmyrythm")
                    scope = {**scope, "path": path, "raw_path": path.encode()}
                await app(scope, receive, send)

            server = uvicorn.Server(uvicorn.Config(prefixed, log_level="error", access_log=False))
            thread = threading.Thread(target=server.run, kwargs={"sockets": [sock.dup()]}, daemon=True)
            thread.start()
            end = time.monotonic() + 20
            while not server.started and thread.is_alive() and time.monotonic() < end:
                time.sleep(0.03)
            if not server.started:
                server.should_exit = True
                thread.join(10)
                pytest.fail("Isolated managed API did not start")
            return server, thread

        server, thread = start()
        restarted = False

        def stop() -> None:
            server.should_exit = True
            thread.join(10)
            assert not thread.is_alive()

        def restart() -> None:
            nonlocal server, thread, restarted
            stop()
            server, thread = start()
            restarted = True

        try:
            exercise(sock.getsockname()[1], SSO_EDGE_SECRET, restart)
            assert restarted
        finally:
            stop()
