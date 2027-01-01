"""Compare a published shell, its entry assets and the live API with an immutable revision."""

from __future__ import annotations

import argparse
import json
import re
import sys
from html.parser import HTMLParser
from typing import Any
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

PROBE_HEADERS = {
    "User-Agent": "FeelMyRythm-release/1.0",
    "Accept": "*/*",
    "Cache-Control": "no-cache",
    "Accept-Encoding": "identity",
}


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


class NoFollow(HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


def _check_login_redirect(origin: str, path: str) -> None:
    # Do not follow the portal or send any credentials. A generic redirect is insufficient.
    url = origin + path
    try:
        with build_opener(NoFollow()).open(Request(url, headers=PROBE_HEADERS), timeout=15):
            raise ValueError("protected screen returned without login")
    except HTTPError as response:
        with response:
            links = response.headers.get_all("Location", [])
            if response.code != 302 or len(links) != 1:
                raise ValueError("expected a single central login redirect") from None
            target = urlsplit(links[0])
            if (
                target.scheme != "https"
                or target.netloc != "bonifacio.work"
                or target.path != "/sso/"
                or target.fragment
                or parse_qs(target.query, keep_blank_values=True, strict_parsing=True) != {"rd": [url]}
            ):
                raise ValueError("unexpected central login destination") from None


def verify(origin: str, revision: str, *, public_sso: bool = False) -> dict[str, object]:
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

    def get(path: str, types: set[str], limit: int) -> tuple[bytes, str, str]:
        url = origin + path
        req = Request(url, headers=PROBE_HEADERS)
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
            api = response.headers.get_all("X-FMR-Revision", [])
            web = response.headers.get_all("X-FMR-Web-Revision", [])
            return payload, api[0] if len(api) == 1 else "", web[0] if len(web) == 1 else ""

    health, server, web = get("/feelmyrythm/api/health", {"application/json"}, 4096)
    if server != revision or json.loads(health) != {"ok": True}:
        raise ValueError("API version or readiness mismatch")
    if public_sso:
        if web != revision:
            raise ValueError("live web image version mismatch")
        for protected in ("/feelmyrythm/", "/feelmyrythm/apple-session.html"):
            _check_login_redirect(origin, protected)
        return {
            "apiRevision": server,
            "webRevision": web,
            "protectedRedirectsChecked": 2,
            "authenticatedScreensChecked": False,
        }
    body, _, _ = get("/feelmyrythm/", {"text/html"}, 1024**2)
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
        content, _, _ = get(path, media, 16 * 1024**2)
        if content.lstrip().startswith(b"<"):
            raise ValueError("asset unexpectedly returned markup")
    return {"apiRevision": server, "webRevision": shell.versions[0], "assetsChecked": len(shell.assets)}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument(
        "--public-sso", action="store_true", help="Check live images and both central login redirects"
    )
    args = parser.parse_args()
    try:
        report = verify(args.origin, args.revision, public_sso=args.public_sso)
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
