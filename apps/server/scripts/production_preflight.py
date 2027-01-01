"""Fail-closed, mostly read-only production dependency preflight.

The command never prints credentials. S3 mutation and SMTP delivery are opt-in flags;
all default checks only authenticate and inspect provider configuration.
"""

from __future__ import annotations

import argparse
import json
import os
import smtplib
import ssl
import sys
import uuid
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass
from email.message import EmailMessage
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen

import boto3
import redis
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text

SERVER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVER_ROOT))

from app.config import Settings  # noqa: E402
from app.storage_capacity import local_capacity  # noqa: E402

EXPECTED_ANDROID_PACKAGE = "work.bonifacio.feelmyrythm"
EXPECTED_IOS_BUNDLE = "work.bonifacio.feelmyrythm"
MOBILE_ORIGINS = ("capacitor://app.feelmyrythm.local", "https://app.feelmyrythm.local")
EXPECTED_LINK_PATHS = {
    "/feelmyrythm/session/*",
    "/feelmyrythm/login",
    "/feelmyrythm/settings",
}


@dataclass(frozen=True)
class CheckResult:
    name: str
    status: str
    detail: str


def validate_s3_configuration(
    cors: dict[str, Any],
    lifecycle: dict[str, Any],
    *,
    web_origin: str,
    mobile_origins: Sequence[str] = (),
    minimum_staging_retention_seconds: int = 0,
) -> dict[str, int]:
    matched: set[int] = set()
    for origin in (web_origin, *mobile_origins):
        methods: set[str] = set()
        upload_allowed = False
        for index, rule in enumerate(cors.get("CORSRules", [])):
            if origin not in rule.get("AllowedOrigins", []):
                continue
            matched.add(index)
            allowed = {str(method).upper() for method in rule.get("AllowedMethods", [])}
            methods.update(allowed)
            headers = {str(header).lower() for header in rule.get("AllowedHeaders", [])}
            if "POST" in allowed and ("*" in headers or "content-type" in headers):
                upload_allowed = True
        if not {"GET", "POST"}.issubset(methods):
            raise ValueError("S3 CORS must allow GET and POST from each required origin")
        if not upload_allowed:
            raise ValueError("S3 CORS must allow the Content-Type request header on POST")

    staging_rules = []
    for rule in lifecycle.get("Rules", []):
        if rule.get("Status") != "Enabled" or "Expiration" not in rule:
            continue
        expiration = rule["Expiration"]
        if expiration == {"ExpiredObjectDeleteMarker": True}:
            continue
        criteria = rule.get("Filter", {})
        if not isinstance(criteria, dict) or "Prefix" in rule and "Filter" in rule:
            raise ValueError("S3 expiration filter cannot be evaluated safely")
        conjunction = criteria.get("And", {})
        if not isinstance(conjunction, dict):
            raise ValueError("S3 expiration filter cannot be evaluated safely")
        prefix = rule.get("Prefix", criteria.get("Prefix", conjunction.get("Prefix", "")))
        if not isinstance(prefix, str):
            raise ValueError("S3 expiration prefix must be a string")
        if "scores/".startswith(prefix) or prefix.startswith("scores/"):
            raise ValueError("S3 expiration may delete originals; require exact staging/ retention")
        if not ("staging/".startswith(prefix) or prefix.startswith("staging/")):
            continue
        days = expiration.get("Days") if isinstance(expiration, dict) else None
        if (
            not isinstance(days, int)
            or isinstance(days, bool)
            or days < 1
            or days * 86400 <= minimum_staging_retention_seconds
        ):
            raise ValueError("S3 lifecycle must protect every staging/ prefix through the late-upload guard")
        # A tagged or size-limited rule cannot prove that all temporary objects expire.
        if prefix == "staging/" and not set(criteria) - {"Prefix"}:
            staging_rules.append(rule)
    if not staging_rules:
        raise ValueError("S3 lifecycle must expire exact staging/ objects after the late-upload guard")
    return {"corsRules": len(matched), "stagingLifecycleRules": len(staging_rules)}


def validate_association_documents(
    apple_document: dict[str, Any],
    android_document: list[dict[str, Any]],
    *,
    team_id: str,
    certificate_fingerprint: str,
) -> None:
    expected_app_id = f"{team_id}.{EXPECTED_IOS_BUNDLE}"
    details = apple_document.get("applinks", {}).get("details", [])
    matching_apple = []
    for detail in details:
        app_ids = detail.get("appIDs", [])
        if not isinstance(app_ids, list):
            raise ValueError("AASA appIDs must be a list")
        if detail.get("appID") == expected_app_id or expected_app_id in app_ids:
            matching_apple.append(detail)
    if not matching_apple:
        raise ValueError("AASA does not delegate to the expected signed iOS app")
    if len(matching_apple) != 1 or "paths" in matching_apple[0]:
        raise ValueError("AASA must contain one unambiguous components list for the signed app")
    paths: set[str] = set()
    for component in matching_apple[0].get("components", []):
        if not isinstance(component, dict) or set(component) - {"/", "comment"}:
            raise ValueError("AASA link exclusions and additional conditions are not allowed")
        path = component.get("/")
        if not isinstance(path, str) or path in paths:
            raise ValueError("AASA paths must be unique strings")
        paths.add(path)
    if paths != EXPECTED_LINK_PATHS:
        raise ValueError("AASA link paths are missing or broader than the application contract")

    normalized_fingerprint = _normalize_fingerprint(certificate_fingerprint)
    matching_android = [
        statement
        for statement in android_document
        if statement.get("target", {}).get("namespace") == "android_app"
        and statement.get("target", {}).get("package_name") == EXPECTED_ANDROID_PACKAGE
        and isinstance(statement.get("relation"), list)
        and isinstance(statement.get("target", {}).get("sha256_cert_fingerprints"), list)
        and normalized_fingerprint
        in {
            _normalize_fingerprint(value)
            for value in statement.get("target", {}).get("sha256_cert_fingerprints", [])
        }
        and "delegate_permission/common.handle_all_urls" in statement.get("relation", [])
    ]
    if not matching_android:
        raise ValueError("assetlinks.json does not delegate to the signed Android app")


def run_preflight(args: argparse.Namespace) -> list[CheckResult]:
    settings_holder: dict[str, Settings] = {}
    results: list[CheckResult] = []

    def configuration() -> str:
        settings = Settings(_env_file=args.env_file)
        if settings.environment != "production":
            raise ValueError("FMR_ENVIRONMENT must be production")
        settings_holder["settings"] = settings
        return "production settings validated"

    results.append(_capture("configuration", configuration))
    settings = settings_holder.get("settings")
    if settings is None:
        return results

    results.append(
        _capture(
            "postgresql",
            lambda: _check_database(
                settings,
                allow_database_behind=args.allow_database_behind,
            ),
        )
    )
    results.append(_capture("redis", lambda: _check_redis(settings)))
    if settings.public_email_workflows_enabled:
        results.append(
            _capture(
                "smtp",
                lambda: _check_smtp(settings, test_recipient=args.send_test_email),
            )
        )
    else:
        results.append(
            CheckResult(
                "smtp",
                "skipped",
                "central SSO mode disables application email workflows",
            )
        )

    if settings.storage_backend == "local":
        results.append(_capture("local-storage", lambda: _check_local_storage(settings)))
    else:
        results.append(
            _capture(
                "s3",
                lambda: _check_s3(settings, exercise=args.exercise_s3, mobile=not args.skip_association),
            )
        )
    if getattr(args, "recovery_dependencies_only", False):
        results.append(
            CheckResult("public-health", "deferred", "recovery only; public checks required after promotion")
        )
    else:
        results.append(_capture("public-health", lambda: _check_public_health(settings)))
    if args.skip_association:
        results.append(CheckResult("mobile-cors", "skipped", "web scope only"))
        results.append(CheckResult("association-files", "skipped", "web scope only"))
    else:
        results.append(_capture("mobile-cors", lambda: _check_mobile_cors(settings)))
        results.append(
            _capture(
                "association-files",
                lambda: _check_public_associations(
                    settings,
                    team_id=args.ios_team_id,
                    certificate_fingerprint=args.android_cert_sha256,
                ),
            )
        )
    return results


def _capture(name: str, check: Callable[[], str]) -> CheckResult:
    try:
        return CheckResult(name, "passed", check())
    except Exception as exc:
        # Provider exceptions frequently embed endpoints, usernames, or signed URLs.
        detail = str(exc) if type(exc) in {ValueError, RuntimeError} else "provider check failed"
        return CheckResult(name, "failed", f"{type(exc).__name__}: {detail[:240]}")


def validate_database_revision_state(
    script: ScriptDirectory,
    *,
    current: set[str],
    expected: set[str],
    allow_database_behind: bool,
) -> int:
    """Return the known pending migration count or reject an unsafe revision state."""

    if not expected:
        raise RuntimeError("repository has no Alembic head")
    if not current:
        raise RuntimeError("database has no recorded Alembic head")
    if current == expected:
        return 0
    if not allow_database_behind:
        raise RuntimeError("database is not at the repository Alembic head")
    if len(current) != 1 or len(expected) != 1:
        raise RuntimeError("pre-migration mode requires a single recorded and target head")
    current_revision = next(iter(current))
    target_revision = next(iter(expected))
    target_path = {revision.revision for revision in script.walk_revisions(base="base", head=target_revision)}
    if current_revision not in target_path:
        raise RuntimeError("database revision is not on the target upgrade path")
    pending = tuple(script.iterate_revisions(target_revision, current_revision))
    if not pending:
        raise RuntimeError("database revision is not behind the target head")
    return len(pending)


def _check_database(settings: Settings, *, allow_database_behind: bool = False) -> str:
    engine = create_engine(settings.database_url, pool_pre_ping=True)
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
            context = MigrationContext.configure(connection)
            current = set(context.get_current_heads())
        alembic_config = Config(str(SERVER_ROOT / "alembic.ini"))
        alembic_config.set_main_option("script_location", str(SERVER_ROOT / "alembic"))
        script = ScriptDirectory.from_config(alembic_config)
        expected = set(script.get_heads())
        pending = validate_database_revision_state(
            script,
            current=current,
            expected=expected,
            allow_database_behind=allow_database_behind,
        )
        if pending:
            return f"reachable; {len(current)} recorded Alembic head(s); {pending} known migration(s) pending"
        return f"reachable; {len(current)} Alembic head(s) current"
    finally:
        engine.dispose()


def _check_redis(settings: Settings) -> str:
    if settings.redis_url is None:
        raise ValueError("Redis URL is missing")
    client = redis.Redis.from_url(settings.redis_url, socket_connect_timeout=5, socket_timeout=5)
    try:
        if client.ping() is not True:
            raise RuntimeError("Redis PING did not return true")
        return "authenticated PING passed"
    finally:
        client.close()


def _check_smtp(settings: Settings, *, test_recipient: str | None) -> str:
    if settings.smtp_host is None or settings.smtp_from_email is None:
        raise ValueError("SMTP settings are missing")
    context = ssl.create_default_context()
    if settings.smtp_use_ssl:
        server: smtplib.SMTP = smtplib.SMTP_SSL(
            settings.smtp_host,
            settings.smtp_port,
            timeout=15,
            context=context,
        )
    else:
        server = smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15)
    with server:
        server.ehlo()
        if settings.smtp_starttls:
            server.starttls(context=context)
            server.ehlo()
        if settings.smtp_username and settings.smtp_password:
            server.login(settings.smtp_username, settings.smtp_password.get_secret_value())
        code, _ = server.noop()
        if not 200 <= code < 300:
            raise RuntimeError("SMTP NOOP was rejected")
        if test_recipient:
            message = EmailMessage()
            message["Subject"] = "FeelMyRythm production delivery preflight"
            message["From"] = str(settings.smtp_from_email)
            message["To"] = test_recipient
            message.set_content("This message confirms the explicitly requested SMTP delivery preflight.")
            server.send_message(message)
    return "TLS/authentication passed" + ("; test message accepted" if test_recipient else "")


def _check_s3(settings: Settings, *, exercise: bool, mobile: bool = False) -> str:
    client = boto3.client(
        "s3",
        region_name=settings.s3_region,
        endpoint_url=settings.s3_endpoint_url or None,
    )
    bucket = settings.s3_bucket or ""
    client.head_bucket(Bucket=bucket)
    summary = validate_s3_configuration(
        client.get_bucket_cors(Bucket=bucket),
        client.get_bucket_lifecycle_configuration(Bucket=bucket),
        web_origin=_origin(settings.web_app_base_url),
        mobile_origins=MOBILE_ORIGINS if mobile else (),
        minimum_staging_retention_seconds=settings.late_upload_guard_seconds,
    )
    if exercise:
        key = f"preflight/{uuid.uuid4()}.txt"
        try:
            client.put_object(Bucket=bucket, Key=key, Body=b"feelmyrythm-preflight")
            response = client.head_object(Bucket=bucket, Key=key)
            if int(response.get("ContentLength", -1)) != len(b"feelmyrythm-preflight"):
                raise RuntimeError("S3 canary object length does not match")
        finally:
            client.delete_object(Bucket=bucket, Key=key)
    return (
        f"bucket reachable; {summary['corsRules']} CORS rule(s); "
        f"{summary['stagingLifecycleRules']} staging lifecycle rule(s)"
        + ("; canary put/head/delete passed" if exercise else "")
    )


def _check_local_storage(settings: Settings) -> str:
    root = settings.local_uploads_dir.resolve()
    if not root.is_dir():
        raise ValueError("local upload root does not exist")
    if not os.access(root, os.R_OK | os.W_OK | os.X_OK):
        raise ValueError("local upload root is not accessible to the runtime user")
    capacity = local_capacity(settings)
    if not capacity.sufficient:
        raise RuntimeError("insufficient upload storage; " + capacity.summary())
    return "persistent local upload root is accessible; " + capacity.summary()


def _check_public_health(settings: Settings) -> str:
    document = _fetch_json(f"{settings.public_api_base_url.rstrip('/')}/api/health")
    if document != {"ok": True}:
        raise RuntimeError("public health response is not authoritative")
    return "public HTTPS health passed"


def _check_public_associations(
    settings: Settings,
    *,
    team_id: str | None,
    certificate_fingerprint: str | None,
) -> str:
    if team_id is None or certificate_fingerprint is None:
        raise ValueError("signed mobile identities are required")
    origin = _origin(settings.web_app_base_url)
    apple = _fetch_association(f"{origin}/.well-known/apple-app-site-association")
    android = _fetch_association(f"{origin}/.well-known/assetlinks.json")
    if not isinstance(apple, dict) or not isinstance(android, list):
        raise TypeError("association documents have the wrong JSON shape")
    validate_association_documents(
        apple,
        android,
        team_id=team_id,
        certificate_fingerprint=certificate_fingerprint,
    )
    return "AASA and assetlinks identities/paths passed"


class _DirectResponse(HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        raise ValueError("mobile preflight endpoints must not redirect")


def _fetch_association(url: str) -> Any:
    request = Request(url, headers={"Accept": "application/json"})
    with build_opener(_DirectResponse()).open(request, timeout=10) as response:
        if response.status != 200 or response.geturl() != url:
            raise ValueError("association files require a direct 200 response")
        if response.headers.get_content_type() != "application/json":
            raise ValueError("association files require application/json")
        payload = response.read(1_048_577)
    if len(payload) > 1_048_576:
        raise ValueError("association document exceeds 1 MiB")
    return json.loads(payload)


def _check_mobile_cors(settings: Settings) -> str:
    if not set(MOBILE_ORIGINS).issubset(settings.cors_origins) or "*" in settings.cors_origins:
        raise ValueError("configure exact installed-app origins in FMR_CORS_ORIGINS")
    api = settings.public_api_base_url.rstrip("/") + "/api"
    endpoints = [
        (_origin(settings.web_app_base_url) + "/sso/mobile/exchange", "POST", "content-type"),
        (api + "/users/me", "GET", "authorization,content-type"),
    ]
    if settings.storage_backend == "local":
        endpoints.extend(
            [
                (api + "/uploads/local/staging/preflight", "PUT", "content-type"),
                (api + "/uploads/local/preflight", "GET", "content-type"),
            ]
        )
    opener = build_opener(_DirectResponse())
    for origin in MOBILE_ORIGINS:
        for url, method, headers in endpoints:
            request = Request(
                url,
                method="OPTIONS",
                headers={
                    "Origin": origin,
                    "Access-Control-Request-Method": method,
                    "Access-Control-Request-Headers": headers,
                },
            )
            with opener.open(request, timeout=10) as response:
                allowed = response.headers
                methods = {
                    item.strip() for item in allowed.get("Access-Control-Allow-Methods", "").split(",")
                }
                names = {
                    item.strip().lower()
                    for item in allowed.get("Access-Control-Allow-Headers", "").split(",")
                }
                if (
                    response.status not in {200, 204}
                    or response.geturl() != url
                    or allowed.get("Access-Control-Allow-Origin") != origin
                    or allowed.get("Access-Control-Allow-Credentials") != "true"
                    or method not in methods
                    or not set(headers.split(",")).issubset(names)
                ):
                    raise ValueError("mobile preflight failed for an installed-app origin")
    return "installed-app HTTPS preflight passed for authentication and API paths"


def _fetch_json(url: str) -> Any:
    request = Request(url, headers={"User-Agent": "FeelMyRythm-Production-Preflight/1"})
    with urlopen(request, timeout=10) as response:  # noqa: S310 - production URL is validated HTTPS
        if response.status != 200:
            raise RuntimeError("public endpoint returned a non-200 response")
        payload = response.read(1_048_577)
    if len(payload) > 1_048_576:
        raise ValueError("public JSON document exceeds 1 MiB")
    return json.loads(payload)


def _origin(url: str) -> str:
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.netloc:
        raise ValueError("public origin must use absolute HTTPS")
    return f"{parsed.scheme}://{parsed.netloc}"


def _normalize_fingerprint(value: str) -> str:
    compact = value.replace(":", "").replace(" ", "").upper()
    if len(compact) != 64 or any(character not in "0123456789ABCDEF" for character in compact):
        raise ValueError("certificate fingerprint must be a SHA-256 value")
    return compact


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, default=Path(".env"))
    parser.add_argument("--ios-team-id", default=None)
    parser.add_argument(
        "--android-cert-sha256", default=None, help="installed app signing certificate, not the upload key"
    )
    parser.add_argument("--skip-association", action="store_true")
    parser.add_argument(
        "--recovery-dependencies-only",
        action="store_true",
        help="Web outage recovery only. Reports readiness to test an isolated candidate, never release success.",
    )
    parser.add_argument(
        "--allow-database-behind",
        action="store_true",
        help=(
            "pre-migration check only; does not run migrations: allow a recorded "
            "Alembic head that is a known ancestor of the target head"
        ),
    )
    parser.add_argument(
        "--exercise-s3",
        action="store_true",
        help="explicitly create, verify, and delete one preflight/ canary object",
    )
    parser.add_argument(
        "--send-test-email",
        help="explicitly send one test message to this recipient after SMTP auth",
    )
    parser.add_argument("--pretty", action="store_true")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    arguments = [argument for argument in (sys.argv[1:] if argv is None else argv) if argument != "--"]
    args = build_parser().parse_args(arguments)
    recovery = args.recovery_dependencies_only
    if recovery and not args.skip_association:
        build_parser().error("dependency-only recovery requires --skip-association")
    results = run_preflight(args)
    required = {
        "configuration",
        "postgresql",
        "redis",
        "smtp",
        "public-health",
        "mobile-cors",
        "association-files",
    }
    by_name = {check.name: check.status for check in results}
    stores = set(by_name) & {"s3", "local-storage"}
    valid = required <= set(by_name) and len(stores) == 1 and len(by_name) == len(results)
    allowed_skips = {"smtp"}
    if args.skip_association:
        allowed_skips.update({"mobile-cors", "association-files"})
    valid = valid and all(
        check.status == "passed"
        or (check.name in allowed_skips and check.status == "skipped")
        or (recovery and check.name == "public-health" and check.status == "deferred")
        for check in results
    )
    output = {
        "scope": "recovery-dependencies"
        if recovery
        else ("web" if args.skip_association else "web-and-mobile"),
        "databaseMode": "known-ancestor" if args.allow_database_behind else "exact-head",
        "passed": valid and not recovery,
        "dependenciesReady": valid if recovery else None,
        "requiresPublicVerification": recovery,
        "skipped": [check.name for check in results if check.status == "skipped"],
        "checks": [asdict(result) for result in results],
    }
    print(json.dumps(output, ensure_ascii=False, indent=2 if args.pretty else None, sort_keys=True))
    # A dependency-only result must never be consumed as a successful release check.
    if recovery and valid:
        return 2
    return 0 if output["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
