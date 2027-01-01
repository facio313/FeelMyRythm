from __future__ import annotations

from email.message import Message
from io import BytesIO
from types import SimpleNamespace
from urllib.request import Request

import pytest
from fastapi.testclient import TestClient

import scripts.production_preflight as check
from app.config import Settings


@pytest.mark.parametrize(
    "origin", ["capacitor://dev.app.feelmyrythm.local", "https://dev.app.feelmyrythm.local"]
)
def test_device_origin_allows_local_preflight_without_bypassing_auth(client: TestClient, origin: str) -> None:
    response = client.options(
        "/api/users/me",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == origin
    assert response.headers["access-control-allow-credentials"] == "true"
    denied = client.get("/api/users/me", headers={"Origin": origin})
    assert denied.status_code == 401
    assert denied.headers["access-control-allow-origin"] == origin
    for other in [*check.MOBILE_ORIGINS, "https://dev.app.feelmyrythm.local.example.test"]:
        denied = client.options(
            "/api/users/me", headers={"Origin": other, "Access-Control-Request-Method": "GET"}
        )
        assert denied.status_code == 400
        assert "access-control-allow-origin" not in denied.headers


def test_explicit_origin_override_and_production_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    assert Settings(_env_file=None, cors_origins=["https://explicit.example"]).cors_origins == [
        "https://explicit.example"
    ]
    monkeypatch.setenv("PORTFOLIO_BRANCH", "main")
    monkeypatch.setenv("PORTFOLIO_AUTH_MODE", "sso")
    monkeypatch.setenv("FMR_SSO_EDGE_SECRET", "test-string-for-test-settings-mobile-preflight-123456789")
    origins = Settings(_env_file=None).cors_origins
    assert set(origins) == {"https://bonifacio.work", *check.MOBILE_ORIGINS}


def test_s3_requires_get_and_upload_header_for_each_device_origin() -> None:
    origin = "https://bonifacio.work"
    cors = {
        "CORSRules": [
            {"AllowedOrigins": [origin], "AllowedMethods": ["GET", "POST"], "AllowedHeaders": ["*"]}
        ]
    }
    lifecycle = {"Rules": [{"Status": "Enabled", "Prefix": "staging/", "Expiration": {"Days": 1}}]}
    with pytest.raises(ValueError, match="GET and POST"):
        check.validate_s3_configuration(
            cors, lifecycle, web_origin=origin, mobile_origins=check.MOBILE_ORIGINS
        )
    cors["CORSRules"].extend(
        [
            {
                "AllowedOrigins": list(check.MOBILE_ORIGINS),
                "AllowedMethods": ["GET"],
                "AllowedHeaders": ["*"],
            },
            {
                "AllowedOrigins": list(check.MOBILE_ORIGINS),
                "AllowedMethods": ["POST"],
                "AllowedHeaders": ["other"],
            },
        ]
    )
    with pytest.raises(ValueError, match="Content-Type"):
        check.validate_s3_configuration(
            cors, lifecycle, web_origin=origin, mobile_origins=check.MOBILE_ORIGINS
        )
    cors["CORSRules"][2]["AllowedHeaders"] = ["Content-Type"]
    summary = check.validate_s3_configuration(
        cors, lifecycle, web_origin=origin, mobile_origins=check.MOBILE_ORIGINS
    )
    assert summary["corsRules"] == 3


@pytest.mark.parametrize(
    "extra", [{"exclude": True}, {"?": {"code": "*"}}, {"#": "*"}, {"caseSensitive": False}]
)
def test_associations_cannot_exclude_or_narrow_published_paths(extra: dict[str, object]) -> None:
    paths = [{"/": path} for path in check.EXPECTED_LINK_PATHS]
    detail = {"appIDs": ["A1B2C3D4E5.work.bonifacio.feelmyrythm"], "components": paths}
    data = {"applinks": {"details": [detail]}}
    paths[0] = {**paths[0], **extra}
    with pytest.raises(ValueError, match="conditions"):
        check.validate_association_documents(
            data, [], team_id="A1B2C3D4E5", certificate_fingerprint="11" * 32
        )
    paths[0] = {"/": paths[0]["/"]}
    paths.append(paths[0])
    with pytest.raises(ValueError, match="unique"):
        check.validate_association_documents(
            data, [], team_id="A1B2C3D4E5", certificate_fingerprint="11" * 32
        )


def test_association_response_is_direct_json(monkeypatch: pytest.MonkeyPatch) -> None:
    url = "https://example.test/.well-known/assetlinks.json"

    class Response(BytesIO):
        status = 200
        headers = Message()
        location = url

        def geturl(self) -> str:
            return self.location

    def opened(request: Request, *, timeout: int) -> Response:
        assert request.full_url == url and timeout > 0
        return Response(b"[]")

    monkeypatch.setattr(check, "build_opener", lambda handler: SimpleNamespace(open=opened))
    Response.headers["Content-Type"] = "application/json; charset=utf-8"
    assert check._fetch_association(url) == []
    for mime in ["text/plain", "text/html"]:
        Response.headers.replace_header("Content-Type", mime)
        with pytest.raises(ValueError, match="application/json"):
            check._fetch_association(url)
    Response.headers.replace_header("Content-Type", "application/json")
    Response.location = url + "?redirected=true"
    with pytest.raises(ValueError, match="direct 200"):
        check._fetch_association(url)
    with pytest.raises(ValueError, match="must not redirect"):
        check._DirectResponse().redirect_request()


def test_mobile_proxy_per_origin_preflight(settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    settings.web_app_base_url = "https://example.test/feelmyrythm"
    settings.public_api_base_url = settings.web_app_base_url
    settings.cors_origins = list(check.MOBILE_ORIGINS)
    origins: set[str] = set()
    requests: list[str] = []
    allow_credentials = True

    class Response(BytesIO):
        status = 204
        headers: dict[str, str]

        def geturl(self) -> str:
            return requests[-1]

    def opened(request: Request, *, timeout: int) -> Response:
        assert request.get_method() == "OPTIONS" and timeout > 0
        requests.append(request.full_url)
        origin = request.get_header("Origin")
        origins.add(origin)
        response = Response()
        response.headers = {
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Credentials": "true" if allow_credentials else "false",
            "Access-Control-Allow-Methods": "GET, POST, PUT",
            "Access-Control-Allow-Headers": "Content-Type, Authorization",
        }
        return response

    monkeypatch.setattr(check, "build_opener", lambda handler: SimpleNamespace(open=opened))
    check._check_mobile_cors(settings)
    assert origins == set(check.MOBILE_ORIGINS)
    assert len(requests) == 8
    allow_credentials = False
    with pytest.raises(ValueError, match="installed-app origin"):
        check._check_mobile_cors(settings)
