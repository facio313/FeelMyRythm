"""Run only against the disposable local nginx/SSO/volume fixture in smoke-runtime-images.sh."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
from collections.abc import Callable
from http.client import HTTPConnection
from typing import Any
from urllib.parse import urlsplit


def exercise(port: int, secret: str, restart: Callable[[], None] | None = None) -> None:
    base = "/feelmyrythm/api"
    headers = {
        "Remote-User": "release-check",
        "Remote-Email": "release-check@example.com",
        "Remote-Name": "Release Check",
        "Remote-Groups": "user,portfolio-v2,access-feelmyrythm",
        "X-Portfolio-Edge-Secret": secret,
    }

    def request(
        method: str,
        path: str,
        body: bytes | None,
        fields: dict[str, str],
        expected: int,
    ) -> bytes:
        conn = HTTPConnection("127.0.0.1", port, timeout=15)
        try:
            conn.request(method, path, body=body, headers=fields)
            response = conn.getresponse()
            if response.status != expected:
                raise RuntimeError(
                    f"Unexpected response to {method} ({response.status})"
                )
            return response.read()
        finally:
            conn.close()

    def post(path: str, payload: dict[str, Any], expected: int = 201) -> dict[str, Any]:
        return json.loads(
            request(
                "POST",
                base + path,
                json.dumps(payload).encode(),
                {
                    **headers,
                    "Content-Type": "application/json",
                },
                expected,
            )
        )

    def signed_path(url: str) -> str:
        parts = urlsplit(url)
        if not parts.path.startswith(base + "/uploads/local/") or not parts.query:
            raise RuntimeError("Unexpected storage backend in managed smoke")
        return parts.path + "?" + parts.query

    if not secret:
        raise ValueError("Missing synthetic edge secret")
    session = post("/auth/sso", {}, 200)
    headers["Authorization"] = "Bearer " + session["accessToken"]
    group = post("/groups", {"name": "Smoke"})
    try:
        project = post("/groups/" + group["id"] + "/projects", {"name": "Rehearsal"})
        item = post("/projects/" + project["id"] + "/repertoire", {"title": "Score"})
        content = b"%PDF-1.7\nmanaged-runtime-volume\n%%EOF"
        upload = post(
            "/repertoire/" + item["id"] + "/scores/presign",
            {
                "filename": "fixture.pdf",
                "sizeBytes": len(content),
                "kind": "full",
                "contentType": "application/pdf",
            },
        )
        request(
            "PUT", signed_path(upload["uploadUrl"]), content, upload["headers"], 204
        )
        path = "/scores/" + upload["scoreId"]
        stored = post(path + "/complete", {"sizeBytes": len(content)}, 200)
        if stored["uploadStatus"] != "ready":
            raise RuntimeError("Upload did not finish")
        if restart is not None:
            restart()
            for _ in range(90):
                try:
                    if json.loads(request("GET", base + "/health", None, {}, 200)) == {
                        "ok": True
                    }:
                        break
                except (RuntimeError, OSError):
                    pass
                time.sleep(1)
            else:
                raise RuntimeError(
                    "Managed API did not recover with its existing uploads"
                )
        download = json.loads(
            request("GET", base + path + "/download", None, headers, 200)
        )
        if request("GET", signed_path(download["url"]), None, {}, 200) != content:
            raise RuntimeError("Managed volume round trip changed bytes")
        request("DELETE", base + path, None, headers, 204)
        request("GET", base + path, None, headers, 404)
    finally:
        request("DELETE", base + "/groups/" + group["id"], None, headers, 204)


if __name__ == "__main__":
    container = sys.argv[2]
    if not re.fullmatch("fmr-runtime-server-(?:local|[0-9]+)-[0-9]+-[0-9]+", container):
        raise ValueError("Expected the isolated smoke container")

    def restart_fixture() -> None:
        subprocess.run(
            ["docker", "restart", container],
            check=True,
            timeout=60,
            stdout=subprocess.DEVNULL,
            env={
                key: value
                for key, value in os.environ.items()
                if key != "SMOKE_EDGE_SECRET"
            },
        )

    exercise(int(sys.argv[1]), os.environ["SMOKE_EDGE_SECRET"], restart_fixture)
    print("Managed SSO exchange and local score lifecycle passed.")
