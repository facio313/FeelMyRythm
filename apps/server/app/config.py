from __future__ import annotations

import os
import re
import secrets
import stat
from functools import cached_property
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import EmailStr, Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

UNSAFE_PRODUCTION_JWT_SECRETS = frozenset(
    {
        "replace-with-a-long-random-value",
        "change-me-before-production-deploy",
    }
)
PORTFOLIO_BUILD_CONTRACT_PATH = Path("/etc/portfolio-auth-build")


def _normalize_portfolio_branch(branch: str, *, source: str) -> str:
    normalized = branch.removeprefix("refs/heads/")
    if not normalized:
        raise ValueError(f"{source} must be non-empty")
    if re.fullmatch(r"[A-Za-z0-9._/-]+", normalized) is None:
        raise ValueError(f"{source} contains unsupported characters")
    return normalized


def _expected_portfolio_auth_mode(branch: str) -> Literal["sso", "local"]:
    if branch == "main":
        return "sso"
    if branch == "dev":
        return "local"
    raise ValueError("unsupported branch; use dev for development or main for production")


def _read_portfolio_build_contract() -> tuple[str, Literal["sso", "local"]] | None:
    try:
        metadata = PORTFOLIO_BUILD_CONTRACT_PATH.lstat()
    except FileNotFoundError:
        return None
    except OSError as exc:
        raise ValueError("immutable server portfolio auth contract is unreadable") from exc
    if not stat.S_ISREG(metadata.st_mode):
        raise ValueError("immutable server portfolio auth contract must be a regular image file")

    try:
        contents = PORTFOLIO_BUILD_CONTRACT_PATH.read_text(encoding="ascii")
    except (OSError, UnicodeError) as exc:
        raise ValueError("immutable server portfolio auth contract is unreadable") from exc

    lines = contents.split("\n")
    if len(lines) != 3 or lines[2] != "":
        raise ValueError("immutable server portfolio auth contract must contain branch and mode")
    branch = _normalize_portfolio_branch(
        lines[0],
        source="immutable server portfolio auth contract branch",
    )
    mode = lines[1]
    expected_mode = _expected_portfolio_auth_mode(branch)
    if mode not in {"sso", "local"} or mode != expected_mode:
        raise ValueError("immutable server portfolio auth contract has an invalid branch/mode mapping")
    return branch, mode


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="FMR_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        populate_by_name=True,
    )

    portfolio_branch: str = Field(validation_alias="PORTFOLIO_BRANCH")
    portfolio_auth_mode: Literal["sso", "local"] = Field(validation_alias="PORTFOLIO_AUTH_MODE")
    environment: Literal["development", "test", "production"] = "development"
    deployment_profile: Literal["standard", "managed_local_sso"] = "standard"
    sso_enabled: bool = False
    sso_edge_secret: SecretStr | None = None
    sso_edge_secret_file: Path | None = None
    database_url: str = "sqlite:///./dev.db"
    auto_create_schema: bool = True

    jwt_secret: SecretStr | None = None
    jwt_issuer: str = "feelmyrythm"
    access_token_minutes: int = 15
    refresh_token_days: int = 30

    google_client_id: str | None = None

    web_app_base_url: str = "http://localhost:5173/feelmyrythm"
    email_verification_minutes: int = Field(default=30, ge=5, le=24 * 60)
    email_verification_resend_seconds: int = Field(default=60, ge=0, le=24 * 60 * 60)
    password_reset_minutes: int = Field(default=30, ge=5, le=24 * 60)
    password_reset_request_seconds: int = Field(default=60, ge=0, le=24 * 60 * 60)
    account_delete_minutes: int = Field(default=15, ge=5, le=60)
    account_delete_request_seconds: int = Field(default=60, ge=0, le=24 * 60 * 60)
    smtp_host: str | None = None
    smtp_port: int = Field(default=587, ge=1, le=65535)
    smtp_username: str | None = None
    smtp_password: SecretStr | None = None
    smtp_from_email: EmailStr | None = None
    smtp_starttls: bool = True
    smtp_use_ssl: bool = False
    mail_worker_count: int = Field(default=2, ge=1, le=16)
    mail_queue_capacity: int = Field(default=128, ge=1, le=10_000)
    mail_shutdown_timeout_seconds: float = Field(default=5.0, ge=0, le=60)
    password_verify_concurrency: int = Field(default=4, ge=1, le=64)

    cors_origins: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173"]
    public_api_base_url: str = "http://localhost:8000"

    storage_backend: Literal["local", "s3"] = "local"
    local_uploads_dir: Path = Path("./uploads")
    max_upload_bytes: int = Field(default=50 * 1024 * 1024, ge=1)
    upload_url_ttl_seconds: int = 900
    s3_bucket: str | None = None
    s3_region: str | None = None
    s3_endpoint_url: str | None = None
    storage_worker_enabled: bool = True
    storage_worker_interval_seconds: float = Field(default=30.0, ge=0.1, le=3600)
    storage_completed_retention_days: int = Field(default=30, ge=0, le=3650)
    storage_delete_timeout_seconds: float = Field(default=30, ge=0.1, le=3600)
    storage_delete_batch_size: int = Field(default=100, ge=1, le=10_000)
    storage_delete_lease_seconds: int = Field(default=300, ge=1, le=24 * 60 * 60)
    storage_delete_retry_base_seconds: int = Field(default=5, ge=1, le=24 * 60 * 60)
    storage_delete_retry_max_seconds: int = Field(default=3600, ge=1, le=7 * 24 * 60 * 60)
    pending_upload_grace_seconds: int = Field(default=900, ge=0, le=24 * 60 * 60)
    legacy_pending_upload_ttl_seconds: int = Field(default=24 * 60 * 60, ge=60)
    late_upload_guard_seconds: int = Field(default=24 * 60 * 60, ge=1)
    staging_redelete_interval_seconds: int = Field(default=900, ge=1)
    local_upload_temp_ttl_seconds: int = Field(default=3600, ge=60)

    omr_enabled: bool = True
    omr_audiveris_command: str = "audiveris"
    omr_worker_count: int = Field(default=1, ge=1, le=4)
    omr_timeout_seconds: int = Field(default=300, ge=10, le=3600)

    room_lead_time_ms: int = 3000
    room_ttl_seconds: int = 1800
    room_cleanup_interval_seconds: int = 30
    room_presence_ttl_seconds: int = Field(default=45, ge=30, le=300)
    room_lock_seconds: int = Field(default=5, ge=1, le=30)
    room_lock_wait_seconds: float = Field(default=2.0, ge=0.1, le=30)
    redis_url: str | None = None
    redis_key_prefix: str = "fmr"

    @field_validator("smtp_from_email", mode="before")
    @classmethod
    def normalize_optional_smtp_from_email(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @model_validator(mode="after")
    def validate_environment(self) -> Settings:
        normalized_branch = _normalize_portfolio_branch(
            self.portfolio_branch,
            source="PORTFOLIO_BRANCH",
        )
        expected_auth_mode = _expected_portfolio_auth_mode(normalized_branch)
        if self.portfolio_auth_mode != expected_auth_mode:
            raise ValueError(
                f"PORTFOLIO_BRANCH={normalized_branch} requires PORTFOLIO_AUTH_MODE={expected_auth_mode}"
            )
        self.portfolio_branch = normalized_branch
        build_contract = _read_portfolio_build_contract()
        if build_contract is not None and build_contract != (
            normalized_branch,
            self.portfolio_auth_mode,
        ):
            raise ValueError(
                "runtime portfolio auth contract differs from the immutable server image contract"
            )
        expected_sso_enabled = expected_auth_mode == "sso"
        if "sso_enabled" in self.model_fields_set and self.sso_enabled != expected_sso_enabled:
            raise ValueError(
                f"FMR_SSO_ENABLED conflicts with the canonical PORTFOLIO_AUTH_MODE ({expected_auth_mode})"
            )
        self.sso_enabled = expected_sso_enabled
        if "cors_origins" not in self.model_fields_set:
            if normalized_branch == "dev" and self.environment != "production":
                self.cors_origins = [
                    "http://localhost:5173",
                    "http://127.0.0.1:5173",
                    "capacitor://dev.app.feelmyrythm.local",
                    "https://dev.app.feelmyrythm.local",
                ]
            elif normalized_branch == "main":
                self.cors_origins = [
                    "https://bonifacio.work",
                    "capacitor://app.feelmyrythm.local",
                    "https://app.feelmyrythm.local",
                ]

        smtp_host_configured = bool(self.smtp_host and self.smtp_host.strip())
        smtp_from_configured = self.smtp_from_email is not None
        smtp_username_configured = bool(self.smtp_username and self.smtp_username.strip())
        smtp_password_configured = bool(self.smtp_password and self.smtp_password.get_secret_value().strip())
        smtp_credentials_configured = smtp_username_configured or smtp_password_configured
        if self.sso_enabled:
            _ = self.resolved_sso_edge_secret
        elif self.deployment_profile == "managed_local_sso":
            raise ValueError("managed-local SSO profile requires FMR_SSO_ENABLED=true")
        if self.environment == "production":
            if self.jwt_secret is None:
                raise ValueError("FMR_JWT_SECRET is required in production")
            if len(self.jwt_secret.get_secret_value()) < 32:
                raise ValueError("FMR_JWT_SECRET must contain at least 32 characters")
            if self.jwt_secret.get_secret_value() in UNSAFE_PRODUCTION_JWT_SECRETS:
                raise ValueError("FMR_JWT_SECRET contains a known deployment placeholder")
            if not self.database_url.startswith(("postgresql://", "postgresql+psycopg://")):
                raise ValueError("production requires a PostgreSQL FMR_DATABASE_URL")
            if self.auto_create_schema:
                raise ValueError("production must use Alembic (FMR_AUTO_CREATE_SCHEMA=false)")
            if not self.storage_worker_enabled:
                raise ValueError("production requires FMR_STORAGE_WORKER_ENABLED=true")
            if self.deployment_profile == "standard":
                if self.storage_backend != "s3":
                    raise ValueError("standard production requires FMR_STORAGE_BACKEND=s3")
                if not self.s3_region or not self.s3_region.strip():
                    raise ValueError("FMR_S3_REGION is required for production S3 storage")
                if self.public_email_workflows_enabled and (
                    not smtp_host_configured or not smtp_from_configured
                ):
                    raise ValueError(
                        "standard production requires FMR_SMTP_HOST and FMR_SMTP_FROM_EMAIL "
                        "for email verification"
                    )
            else:
                if self.storage_backend != "local":
                    raise ValueError("managed-local SSO production requires FMR_STORAGE_BACKEND=local")
                if not self.local_uploads_dir.is_absolute():
                    raise ValueError(
                        "managed-local SSO production requires an absolute FMR_LOCAL_UPLOADS_DIR"
                    )
                if smtp_host_configured or smtp_from_configured:
                    raise ValueError(
                        "managed-local SSO production keeps SMTP disabled; central SSO owns "
                        "account email workflows"
                    )
            web_app_url = urlsplit(self.web_app_base_url)
            if web_app_url.scheme != "https" or not web_app_url.netloc:
                raise ValueError("production FMR_WEB_APP_BASE_URL must be an absolute https URL")
            if web_app_url.query or web_app_url.fragment:
                raise ValueError("production FMR_WEB_APP_BASE_URL cannot contain a query or fragment")
            public_api_url = urlsplit(self.public_api_base_url)
            if public_api_url.scheme != "https" or not public_api_url.netloc:
                raise ValueError("production FMR_PUBLIC_API_BASE_URL must be an absolute https URL")
            if public_api_url.query or public_api_url.fragment:
                raise ValueError("production FMR_PUBLIC_API_BASE_URL cannot contain a query or fragment")
            if self.public_email_workflows_enabled and self.smtp_starttls == self.smtp_use_ssl:
                raise ValueError("production requires exactly one of FMR_SMTP_STARTTLS or FMR_SMTP_USE_SSL")
            if self.redis_url is None or not self.redis_url.strip():
                raise ValueError("production requires FMR_REDIS_URL for multi-instance room state")
        if smtp_host_configured != smtp_from_configured:
            raise ValueError("FMR_SMTP_HOST and FMR_SMTP_FROM_EMAIL must be configured together")
        if self.sso_enabled and (smtp_host_configured or smtp_from_configured or smtp_credentials_configured):
            raise ValueError(
                "SSO mode delegates account email workflows to the central identity provider; "
                "do not configure app SMTP"
            )
        if smtp_username_configured != smtp_password_configured:
            raise ValueError("FMR_SMTP_USERNAME and FMR_SMTP_PASSWORD must be configured together")
        if smtp_host_configured and self.smtp_starttls and self.smtp_use_ssl:
            raise ValueError("FMR_SMTP_STARTTLS and FMR_SMTP_USE_SSL cannot both be enabled")
        if self.storage_backend == "s3" and (self.s3_bucket is None or not self.s3_bucket.strip()):
            raise ValueError("FMR_S3_BUCKET is required for S3 storage")
        if self.storage_delete_retry_base_seconds > self.storage_delete_retry_max_seconds:
            raise ValueError(
                "FMR_STORAGE_DELETE_RETRY_BASE_SECONDS cannot exceed FMR_STORAGE_DELETE_RETRY_MAX_SECONDS"
            )
        if self.staging_redelete_interval_seconds > self.late_upload_guard_seconds:
            raise ValueError(
                "FMR_STAGING_REDELETE_INTERVAL_SECONDS cannot exceed FMR_LATE_UPLOAD_GUARD_SECONDS"
            )
        if self.omr_enabled and not self.omr_audiveris_command.strip():
            raise ValueError("FMR_OMR_AUDIVERIS_COMMAND is required when OMR is enabled")
        if self.redis_url is not None:
            redis_url = urlsplit(self.redis_url)
            if redis_url.scheme not in {"redis", "rediss"} or not redis_url.hostname:
                raise ValueError("FMR_REDIS_URL must be an absolute redis:// or rediss:// URL")
        if not self.redis_key_prefix.strip() or any(
            character.isspace() for character in self.redis_key_prefix
        ):
            raise ValueError("FMR_REDIS_KEY_PREFIX must be non-empty and contain no whitespace")
        return self

    @property
    def public_email_workflows_enabled(self) -> bool:
        return self.deployment_profile == "standard" and not self.sso_enabled

    @cached_property
    def resolved_sso_edge_secret(self) -> str:
        if self.sso_edge_secret_file is not None:
            secret_path = self.sso_edge_secret_file
            if self.environment == "production" and not secret_path.is_absolute():
                raise ValueError("FMR_SSO_EDGE_SECRET_FILE must be absolute in production")
            open_flags = os.O_RDONLY
            if hasattr(os, "O_CLOEXEC"):
                open_flags |= os.O_CLOEXEC
            if hasattr(os, "O_NOFOLLOW"):
                open_flags |= os.O_NOFOLLOW
            try:
                file_descriptor = os.open(secret_path, open_flags)
            except OSError as exc:
                raise ValueError("FMR_SSO_EDGE_SECRET_FILE is not readable") from exc
            try:
                metadata = os.fstat(file_descriptor)
                mode = stat.S_IMODE(metadata.st_mode)
                if not stat.S_ISREG(metadata.st_mode):
                    raise ValueError("FMR_SSO_EDGE_SECRET_FILE must be a regular file")
                if self.environment == "production":
                    if os.getegid() != 0:
                        raise ValueError("production FMR_SSO_EDGE_SECRET_FILE requires effective GID 0")
                    if metadata.st_uid != 0 or metadata.st_gid != 0:
                        raise ValueError(
                            "production FMR_SSO_EDGE_SECRET_FILE must be owned by container root:root"
                        )
                    if mode != 0o640:
                        raise ValueError("production FMR_SSO_EDGE_SECRET_FILE must use container mode 0640")
                elif mode & 0o177 or not mode & 0o400:
                    raise ValueError("FMR_SSO_EDGE_SECRET_FILE must be owner-readable mode 0600 or 0400")
                if metadata.st_size < 32 or metadata.st_size > 4096:
                    raise ValueError("FMR_SSO_EDGE_SECRET_FILE must contain 32 to 4096 bytes")
                raw_secret = os.read(file_descriptor, 4097)
            except OSError as exc:
                raise ValueError("FMR_SSO_EDGE_SECRET_FILE is not readable") from exc
            finally:
                os.close(file_descriptor)
            secret_bytes = raw_secret.rstrip(b"\r\n")
            if (
                len(secret_bytes) < 32
                or len(secret_bytes) > 4096
                or any(byte < 33 or byte > 126 for byte in secret_bytes)
            ):
                raise ValueError("FMR_SSO_EDGE_SECRET_FILE must contain a 32 to 4096 byte printable secret")
            return secret_bytes.decode("ascii")
        if self.sso_edge_secret is None:
            raise ValueError(
                "FMR_SSO_EDGE_SECRET_FILE or FMR_SSO_EDGE_SECRET is required when SSO is enabled"
            )
        secret = self.sso_edge_secret.get_secret_value()
        try:
            secret_bytes = secret.encode("ascii")
        except UnicodeEncodeError as exc:
            raise ValueError("FMR_SSO_EDGE_SECRET must be printable ASCII") from exc
        if (
            len(secret_bytes) < 32
            or len(secret_bytes) > 4096
            or any(byte < 33 or byte > 126 for byte in secret_bytes)
        ):
            raise ValueError("FMR_SSO_EDGE_SECRET must contain 32 to 4096 printable characters")
        return secret

    @cached_property
    def signing_secret(self) -> str:
        if self.jwt_secret is not None:
            return self.jwt_secret.get_secret_value()
        # Development-only process secret: never persisted or embedded in source.
        return secrets.token_urlsafe(48)


def load_settings() -> Settings:
    return Settings()
