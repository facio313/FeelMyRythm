"""Compare a published shell, its entry assets and the live API with an immutable revision."""

from __future__ import annotations

import argparse
import json
import re
import sys
from html.parser import HTMLParser
from typing import Any
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class DirectOnly(HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        raise ValueError("unexpected redirect; public verification incomplete")


class Shell(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.versions: list[str] = []
        self.assets: dict[str, str] = {}
        self.mount = False
        self.module = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        fields = dict(attrs)
        if tag == "meta" and fields.get("name") == "fmr-revision":
            self.versions.append(fields.get("content") or "")
        if tag == "div" and fields.get("id") == "root":
            self.mount = True
        if tag == "script" and fields.get("type") == "module" and fields.get("src"):
            self.module = True
            self.assets[fields.get("src") or ""] = "script"
        if tag == "link" and fields.get("rel") in {"stylesheet", "modulepreload"}:
            self.assets[fields.get("href") or ""] = (
                "stylesheet" if fields.get("rel") == "stylesheet" else "script"
            )


def verify(origin: str, revision: str) -> dict[str, object]:
    if not re.fullmatch("[0-9a-f]{40}", revision):
        raise ValueError("expected a full lowercase commit identifier")
    parts = urlsplit(origin)
    if not (
        origin == "https://bonifacio.work"
        or re.fullmatch(r"http://127\.0\.0\.1:[0-9]{1,5}", origin)
        and parts.port
    ):
        raise ValueError("expected the configured origin or an isolated loopback server")
    opener = build_opener(DirectOnly())

    def get(path: str, types: set[str], limit: int) -> tuple[bytes, str]:
        url = origin + path
        req = Request(url, headers={"Cache-Control": "no-cache", "Accept-Encoding": "identity"})
        with opener.open(req, timeout=15) as response:
            if (
                response.status != 200
                or response.geturl() != url
                or response.headers.get_content_type() not in types
            ):
                raise ValueError("unexpected response status or media type")
            payload = response.read(limit + 1)
            if not payload.strip() or len(payload) > limit:
                raise ValueError("empty or oversized release response")
            return payload, response.headers.get("X-FMR-Revision", "")

    health, server = get("/feelmyrythm/api/health", {"application/json"}, 4096)
    if server != revision or json.loads(health) != {"ok": True}:
        raise ValueError("API version or readiness mismatch")
    body, _ = get("/feelmyrythm/", {"text/html"}, 1024**2)
    shell = Shell()
    shell.feed(body.decode("utf-8"))
    shell.close()
    if not shell.mount or shell.versions != [revision]:
        raise ValueError("web shell version or mount mismatch")
    if not 1 <= len(shell.assets) <= 80 or not shell.module:
        raise ValueError("web entry is missing or ambiguous")
    for path, kind in shell.assets.items():
        if not re.fullmatch(r"/feelmyrythm/assets/[A-Za-z0-9_.-]+\.(?:js|css)", path):
            raise ValueError("unexpected asset path")
        media = {"application/javascript", "text/javascript"} if kind == "script" else {"text/css"}
        content, _ = get(path, media, 16 * 1024**2)
        if content.lstrip().startswith(b"<"):
            raise ValueError("asset unexpectedly returned markup")
    return {"apiRevision": server, "webRevision": shell.versions[0], "assetsChecked": len(shell.assets)}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", required=True)
    parser.add_argument("--revision", required=True)
    args = parser.parse_args()
    try:
        report = verify(args.origin, args.revision)
    except HTTPError as exc:
        print(f"Release verification incomplete (HTTP {exc.code}).", file=sys.stderr)
        return 1
    except (ValueError, OSError) as exc:
        # Avoid writing proxy URLs, headers, HTML or user identity to a CI log.
        print(f"Release verification incomplete ({type(exc).__name__}).", file=sys.stderr)
        return 1
    print(json.dumps(report, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
