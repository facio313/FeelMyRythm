from __future__ import annotations

from typing import Any
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient
from httpx import Response

from .conftest import FIXTURE_PASSWORD, auth


def _check_cors(response: Response, origin: str, status: int) -> None:
    assert response.status_code == status
    assert response.headers["access-control-allow-origin"] == origin
    assert response.headers["access-control-allow-credentials"] == "true"
    assert "origin" in response.headers["vary"].lower().split(", ")


@pytest.mark.parametrize(
    "origin", ["capacitor://dev.app.feelmyrythm.local", "https://dev.app.feelmyrythm.local"]
)
def test_mobile_local_login_and_signed_score_transfer(
    client: TestClient, ensemble: dict[str, Any], origin: str
) -> None:
    def preflight(path: str, method: str, headers: str) -> None:
        response = client.options(
            path,
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": method,
                "Access-Control-Request-Headers": headers,
            },
        )
        _check_cors(response, origin, 200)
        assert method in response.headers["access-control-allow-methods"].split(", ")
        allowed = response.headers["access-control-allow-headers"].lower().split(", ")
        assert set(headers.split(",")) <= set(allowed)

    preflight("/api/auth/login", "POST", "content-type")
    login = client.post(
        "/api/auth/login",
        headers={"Origin": origin},
        json={"email": ensemble["leader"]["user"]["email"], "password": FIXTURE_PASSWORD},
    )
    _check_cors(login, origin, 200)
    authenticated = {"Origin": origin, **auth(login.json()["accessToken"])}
    preflight("/api/groups", "GET", "authorization")
    _check_cors(client.get("/api/groups", headers={"Origin": origin}), origin, 401)
    groups = client.get("/api/groups", headers=authenticated)
    _check_cors(groups, origin, 200)
    assert ensemble["group"]["id"] in [group["id"] for group in groups.json()]

    payload = b"%PDF-1.7\nsynthetic-score"
    path = f"/api/repertoire/{ensemble['repertoire']['id']}/scores/presign"
    preflight(path, "POST", "authorization,content-type")
    presign = client.post(
        path,
        headers=authenticated,
        json={
            "filename": "mobile.pdf",
            "contentType": "application/pdf",
            "sizeBytes": len(payload),
            "kind": "part",
            "instrument": "violin",
        },
    )
    _check_cors(presign, origin, 201)
    target = presign.json()
    assert urlsplit(target["uploadUrl"]).netloc == "testserver"
    assert "authorization" not in {key.lower() for key in target["headers"]}
    preflight(target["uploadUrl"], "PUT", "content-type")
    uploaded = client.put(
        target["uploadUrl"], headers={"Origin": origin, **target["headers"]}, content=payload
    )
    _check_cors(uploaded, origin, 204)
    score = f"/api/scores/{target['scoreId']}"
    completed = client.post(f"{score}/complete", headers=authenticated, json={"sizeBytes": len(payload)})
    _check_cors(completed, origin, 200)
    download = client.get(f"{score}/download", headers=authenticated)
    _check_cors(download, origin, 200)
    url = download.json()["url"]
    assert urlsplit(url).netloc == "testserver"
    content = client.get(url, headers={"Origin": origin})
    _check_cors(content, origin, 200)
    assert content.content == payload
    _check_cors(client.get(urlsplit(url).path, headers={"Origin": origin}), origin, 422)

    for other in ("null", "https://dev.app.feelmyrythm.local.example.test"):
        denied = client.options(
            target["uploadUrl"], headers={"Origin": other, "Access-Control-Request-Method": "PUT"}
        )
        assert denied.status_code == 400
        assert "access-control-allow-origin" not in denied.headers
        assert "access-control-allow-origin" not in client.get(url, headers={"Origin": other}).headers
