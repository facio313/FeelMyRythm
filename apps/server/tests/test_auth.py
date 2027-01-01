from __future__ import annotations

import hashlib
from datetime import timedelta
from threading import Event, Thread

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from pydantic import SecretStr
from sqlalchemy import func, select

from app.config import Settings
from app.mailer import EmailVerificationMessage, MailDeliveryError, MailDeliveryManager
from app.main import create_app
from app.models import RefreshSession, User, utcnow
from app.routers.auth import LOCAL_AUTH_DISABLED
from app.security import (
    DUMMY_PASSWORD_HASH,
    GoogleIdentity,
    PasswordVerificationBusy,
    PasswordVerifier,
    _jwt_encode,
    hash_password,
    verify_password,
)

from .conftest import FakeGoogleVerifier, FakeMailSender, auth, register

SSO_EDGE_SECRET = "test-fmr-edge-secret-with-at-least-32-characters"
FMR_USER_GROUPS = "user,portfolio-v2,access-feelmyrythm"
FMR_ADMIN_GROUPS = "user,admin,portfolio-v2,access-feelmyrythm"
FMR_CHIEF_GROUPS = "user,admin,chief-admin,portfolio-v2"


def sso_headers(
    subject: str,
    email: str,
    *,
    display_name: str = "Portfolio user",
    edge_secret: str = SSO_EDGE_SECRET,
    groups: str = FMR_USER_GROUPS,
) -> dict[str, str]:
    return {
        "Remote-User": subject,
        "Remote-Email": email,
        "Remote-Name": display_name,
        "Remote-Groups": groups,
        "X-Portfolio-Edge-Secret": edge_secret,
    }


def managed_sso_settings(settings: Settings) -> Settings:
    return settings.model_copy(
        update={
            "portfolio_branch": "main",
            "portfolio_auth_mode": "sso",
            "deployment_profile": "managed_local_sso",
            "sso_enabled": True,
            "sso_edge_secret": SecretStr(SSO_EDGE_SECRET),
        }
    )


def test_managed_local_sso_profile_disables_local_account_workflows(
    settings: Settings,
    mail_sender: FakeMailSender,
) -> None:
    limited = managed_sso_settings(settings)
    with TestClient(
        create_app(
            limited,
            google_verifier=FakeGoogleVerifier(),
            mail_sender=mail_sender,
        )
    ) as limited_client:
        requests = (
            limited_client.post(
                "/api/auth/register",
                json={"email": "owner@example.com", "displayName": "Owner"},
            ),
            limited_client.post(
                "/api/auth/resend-verification",
                json={"email": "owner@example.com"},
            ),
            limited_client.post(
                "/api/auth/request-password-reset",
                json={"email": "owner@example.com"},
            ),
            limited_client.post(
                "/api/auth/google",
                json={"idToken": "valid-google-token"},
            ),
        )
        assert all(response.status_code == 403 for response in requests)
        assert all(response.json()["detail"] == LOCAL_AUTH_DISABLED for response in requests)
        with limited_client.app.state.database.session_factory() as session:
            assert session.scalar(select(func.count()).select_from(User)) == 0

    assert mail_sender.messages == []
    assert mail_sender.password_reset_messages == []


def test_sso_links_an_existing_owner_once_and_removes_local_credentials(
    settings: Settings,
    mail_sender: FakeMailSender,
) -> None:
    sso_settings = managed_sso_settings(settings)
    with TestClient(
        create_app(
            sso_settings,
            google_verifier=FakeGoogleVerifier(),
            mail_sender=mail_sender,
        )
    ) as sso_client:
        with sso_client.app.state.database.session_factory() as session:
            owner = User(
                email="owner@example.com",
                display_name="Owner",
                password_hash=hash_password("legacy-password"),
                email_verified_at=None,
            )
            session.add(owner)
            session.commit()

        assert sso_client.post("/api/auth/sso").status_code == 401
        assert (
            sso_client.post(
                "/api/auth/sso",
                headers={"Remote-User": "owner", "Remote-Email": "owner@example.com"},
            ).status_code
            == 401
        )

        exchanged = sso_client.post(
            "/api/auth/sso",
            headers=sso_headers("owner", "OWNER@example.com", display_name="Central owner"),
        )
        assert exchanged.status_code == 200, exchanged.text
        payload = exchanged.json()
        assert payload["user"]["email"] == "owner@example.com"
        assert payload["user"]["displayName"] == "Central owner"
        assert payload["user"]["emailVerifiedAt"] is not None
        protected_headers = {
            **auth(payload["accessToken"]),
            **sso_headers("owner", "owner@example.com"),
        }
        assert sso_client.get("/api/users/me", headers=protected_headers).status_code == 200
        with sso_client.app.state.database.session_factory() as session:
            linked_owner = session.scalar(select(User).where(User.email == "owner@example.com"))
            assert linked_owner is not None
            assert linked_owner.sso_subject == "owner"
            assert linked_owner.password_hash is None
            assert linked_owner.email_verified_at is not None
            with pytest.raises(ValueError, match="immutable"):
                linked_owner.sso_subject = "reassigned-owner"
            session.rollback()

        conflicting_relink = sso_client.post(
            "/api/auth/sso",
            headers=sso_headers("different-owner", "owner@example.com"),
        )
        assert conflicting_relink.status_code == 409
        assert (
            sso_client.post(
                "/api/users/me/delete-challenge",
                headers=protected_headers,
            ).status_code
            == 403
        )
        assert (
            sso_client.request(
                "DELETE",
                "/api/users/me",
                headers=protected_headers,
                json={"email": "owner@example.com", "currentPassword": "legacy-password"},
            ).status_code
            == 403
        )


def test_repeated_sso_exchange_removes_reintroduced_local_credentials_and_sessions(
    settings: Settings,
    mail_sender: FakeMailSender,
) -> None:
    headers = sso_headers("central-owner", "owner@example.com")
    with TestClient(
        create_app(
            managed_sso_settings(settings),
            google_verifier=FakeGoogleVerifier(),
            mail_sender=mail_sender,
        )
    ) as sso_client:
        initial = sso_client.post("/api/auth/sso", headers=headers)
        assert initial.status_code == 200, initial.text
        initial_tokens = initial.json()
        user_id = initial_tokens["user"]["id"]

        with sso_client.app.state.database.session_factory() as session:
            linked_user = session.get(User, user_id)
            assert linked_user is not None
            linked_user.password_hash = hash_password("reintroduced-password")
            linked_user.google_subject = "reintroduced-google-subject"
            session.commit()

        projected = sso_client.post("/api/auth/sso", headers=headers)
        assert projected.status_code == 200, projected.text
        projected_tokens = projected.json()
        assert projected_tokens["user"]["id"] == user_id

        with sso_client.app.state.database.session_factory() as session:
            linked_user = session.get(User, user_id)
            assert linked_user is not None
            assert linked_user.password_hash is None
            assert linked_user.google_subject is None
            assert linked_user.auth_generation == 1
            assert (
                session.scalar(
                    select(func.count()).select_from(RefreshSession).where(RefreshSession.user_id == user_id)
                )
                == 1
            )

        assert (
            sso_client.get(
                "/api/users/me",
                headers={**auth(initial_tokens["accessToken"]), **headers},
            ).status_code
            == 401
        )
        assert (
            sso_client.post(
                "/api/auth/refresh",
                headers=headers,
                json={"refreshToken": initial_tokens["refreshToken"]},
            ).status_code
            == 401
        )
        assert (
            sso_client.get(
                "/api/users/me",
                headers={**auth(projected_tokens["accessToken"]), **headers},
            ).status_code
            == 200
        )


def test_sso_mode_disables_local_credential_routes(
    settings: Settings,
    mail_sender: FakeMailSender,
) -> None:
    sso_settings = settings.model_copy(
        update={
            "portfolio_branch": "main",
            "portfolio_auth_mode": "sso",
            "sso_enabled": True,
            "sso_edge_secret": SecretStr(SSO_EDGE_SECRET),
        }
    )
    with TestClient(
        create_app(
            sso_settings,
            google_verifier=FakeGoogleVerifier(),
            mail_sender=mail_sender,
        )
    ) as sso_client:
        responses = (
            sso_client.post(
                "/api/auth/register",
                json={"email": "owner@example.com", "displayName": "Owner"},
            ),
            sso_client.post(
                "/api/auth/login",
                json={"email": "owner@example.com", "password": "legacy-password"},
            ),
            sso_client.post("/api/auth/google", json={"idToken": "valid-google-token"}),
            sso_client.post(
                "/api/auth/request-password-reset",
                json={"email": "owner@example.com"},
            ),
        )
        assert all(response.status_code == 403 for response in responses)
        assert all(response.json()["detail"] == LOCAL_AUTH_DISABLED for response in responses)


def test_sso_endpoint_is_not_available_when_disabled(client: TestClient) -> None:
    response = client.post(
        "/api/auth/sso",
        headers={"Remote-User": "owner@example.com", "Remote-Email": "owner@example.com"},
    )
    assert response.status_code == 404


def test_managed_sso_provisions_subject_first_and_fails_closed_on_collisions(
    settings: Settings,
    mail_sender: FakeMailSender,
) -> None:
    with TestClient(
        create_app(
            managed_sso_settings(settings),
            google_verifier=FakeGoogleVerifier(),
            mail_sender=mail_sender,
        )
    ) as sso_client:
        alpha = sso_client.post(
            "/api/auth/sso",
            headers=sso_headers("central-alpha", "alpha@example.com", display_name="Alpha"),
        )
        beta = sso_client.post(
            "/api/auth/sso",
            headers=sso_headers("central-beta", "beta@example.com", display_name="Beta"),
        )
        assert alpha.status_code == 200, alpha.text
        assert beta.status_code == 200, beta.text
        assert alpha.json()["user"]["emailVerifiedAt"] is not None

        changed_email = sso_client.post(
            "/api/auth/sso",
            headers=sso_headers("central-alpha", "alpha-renamed@example.com"),
        )
        assert changed_email.status_code == 200, changed_email.text
        assert changed_email.json()["user"]["id"] == alpha.json()["user"]["id"]
        assert changed_email.json()["user"]["email"] == "alpha-renamed@example.com"

        subject_email_collision = sso_client.post(
            "/api/auth/sso",
            headers=sso_headers("central-alpha", "beta@example.com"),
        )
        email_subject_collision = sso_client.post(
            "/api/auth/sso",
            headers=sso_headers("central-gamma", "beta@example.com"),
        )
        assert subject_email_collision.status_code == 409
        assert email_subject_collision.status_code == 409
        with sso_client.app.state.database.session_factory() as session:
            users = session.scalars(select(User).order_by(User.email)).all()
            assert len(users) == 2
            assert {user.sso_subject for user in users} == {"central-alpha", "central-beta"}
            assert all(user.is_active and user.email_verified_at is not None for user in users)
            assert all(user.password_hash is None and user.google_subject is None for user in users)


def test_standard_sso_provisions_unknown_central_users_without_app_email_workflows(
    settings: Settings,
    mail_sender: FakeMailSender,
) -> None:
    standard_sso = settings.model_copy(
        update={
            "portfolio_branch": "main",
            "portfolio_auth_mode": "sso",
            "sso_enabled": True,
            "sso_edge_secret": SecretStr(SSO_EDGE_SECRET),
        }
    )
    with TestClient(create_app(standard_sso, mail_sender=mail_sender)) as sso_client:
        response = sso_client.post(
            "/api/auth/sso",
            headers=sso_headers("unknown", "unknown@example.com"),
        )
    assert response.status_code == 200, response.text
    assert response.json()["user"]["email"] == "unknown@example.com"
    assert response.json()["user"]["emailVerifiedAt"] is not None


def test_sso_bearer_refresh_and_logout_require_matching_edge_identity(
    settings: Settings,
    mail_sender: FakeMailSender,
) -> None:
    with TestClient(create_app(managed_sso_settings(settings), mail_sender=mail_sender)) as sso_client:
        exchange = sso_client.post(
            "/api/auth/sso",
            headers=sso_headers("central-owner", "owner@example.com"),
        )
        assert exchange.status_code == 200, exchange.text
        tokens = exchange.json()
        bearer = auth(tokens["accessToken"])

        assert sso_client.get("/api/health").status_code == 200
        assert sso_client.get("/api/users/me", headers=bearer).status_code == 401
        wrong_secret = sso_client.get(
            "/api/users/me",
            headers={
                **bearer,
                **sso_headers("central-owner", "owner@example.com", edge_secret="wrong"),
            },
        )
        assert wrong_secret.status_code == 401
        assert SSO_EDGE_SECRET not in wrong_secret.text
        assert (
            sso_client.get(
                "/api/users/me",
                headers={**bearer, **sso_headers("another-subject", "owner@example.com")},
            ).status_code
            == 401
        )
        assert (
            sso_client.get(
                "/api/users/me",
                headers={**bearer, **sso_headers("central-owner", "owner@example.com")},
            ).status_code
            == 200
        )

        refresh_body = {"refreshToken": tokens["refreshToken"]}
        assert sso_client.post("/api/auth/refresh", json=refresh_body).status_code == 401
        assert (
            sso_client.post(
                "/api/auth/refresh",
                headers=sso_headers("another-subject", "owner@example.com"),
                json=refresh_body,
            ).status_code
            == 401
        )
        rotated = sso_client.post(
            "/api/auth/refresh",
            headers=sso_headers("central-owner", "owner@example.com"),
            json=refresh_body,
        )
        assert rotated.status_code == 200, rotated.text

        logout_body = {"refreshToken": rotated.json()["refreshToken"]}
        assert (
            sso_client.post(
                "/api/auth/logout",
                headers=sso_headers("another-subject", "owner@example.com"),
                json=logout_body,
            ).status_code
            == 401
        )
        assert (
            sso_client.post(
                "/api/auth/logout",
                headers=sso_headers("central-owner", "owner@example.com"),
                json=logout_body,
            ).status_code
            == 200
        )
        assert (
            sso_client.post(
                "/api/auth/refresh",
                headers=sso_headers("central-owner", "owner@example.com"),
                json=logout_body,
            ).status_code
            == 401
        )


def test_health_email_auth_refresh_rotation_and_logout(client: TestClient) -> None:
    assert client.get("/api/health").json() == {"ok": True}
    tokens = register(client, "  Musician@Example.COM  ", "Musician")
    assert tokens["tokenType"] == "bearer"
    assert tokens["expiresIn"] > 0
    assert tokens["user"]["email"] == "musician@example.com"

    duplicate = client.post(
        "/api/auth/register",
        json={
            "email": "musician@example.com",
            "displayName": "Duplicate",
        },
    )
    assert duplicate.status_code == 201
    assert (
        client.post(
            "/api/auth/login",
            json={"email": "musician@example.com", "password": "wrong-password"},
        ).status_code
        == 401
    )

    login = client.post(
        "/api/auth/login",
        json={"email": "MUSICIAN@example.com", "password": "correct-horse-battery-staple"},
    )
    assert login.status_code == 200
    me = client.get("/api/users/me", headers=auth(login.json()["accessToken"]))
    assert me.json()["displayName"] == "Musician"

    old_refresh = tokens["refreshToken"]
    rotated = client.post("/api/auth/refresh", json={"refreshToken": old_refresh})
    assert rotated.status_code == 200
    assert rotated.json()["refreshToken"] != old_refresh
    assert client.post("/api/auth/refresh", json={"refreshToken": old_refresh}).status_code == 401
    new_refresh = rotated.json()["refreshToken"]
    assert client.post("/api/auth/logout", json={"refreshToken": new_refresh}).status_code == 200
    assert client.post("/api/auth/refresh", json={"refreshToken": new_refresh}).status_code == 401


def test_google_verifier_adapter_and_verified_email_gate(client: TestClient) -> None:
    response = client.post("/api/auth/google", json={"idToken": "valid-google-token"})
    assert response.status_code == 200
    assert response.json()["user"]["email"] == "google@example.com"
    again = client.post("/api/auth/google", json={"idToken": "valid-google-token"})
    assert again.status_code == 200
    assert again.json()["user"]["id"] == response.json()["user"]["id"]
    assert client.post("/api/auth/google", json={"idToken": "unverified-google-token"}).status_code == 401


def test_login_runs_unknown_unverified_and_passwordless_accounts_through_fixed_cost_check(
    client: TestClient,
) -> None:
    verified = register(client, "verified-login@example.com")
    pending = client.post(
        "/api/auth/register",
        json={"email": "pending-login@example.com", "displayName": "Pending"},
    )
    assert pending.status_code == 201
    google = client.post("/api/auth/google", json={"idToken": "valid-google-token"})
    assert google.status_code == 200

    class RecordingPasswordVerifier:
        def __init__(self) -> None:
            self.hashes: list[str | None] = []

        def verify(self, password: str, password_hash: str | None) -> bool:
            assert password == "wrong-password"
            self.hashes.append(password_hash)
            return False

    recorder = RecordingPasswordVerifier()
    client.app.state.password_verifier = recorder
    responses = [
        client.post(
            "/api/auth/login",
            json={"email": "missing-login@example.com", "password": "wrong-password"},
        ),
        client.post(
            "/api/auth/login",
            json={"email": verified["user"]["email"], "password": "wrong-password"},
        ),
        client.post(
            "/api/auth/login",
            json={"email": "pending-login@example.com", "password": "wrong-password"},
        ),
        client.post(
            "/api/auth/login",
            json={"email": google.json()["user"]["email"], "password": "wrong-password"},
        ),
    ]

    assert [response.status_code for response in responses] == [401, 401, 403, 401]
    assert len(recorder.hashes) == 4
    assert recorder.hashes[0] is None
    assert recorder.hashes[1] is not None
    assert recorder.hashes[2:] == [None, None]


def test_password_verifier_uses_dummy_bcrypt_and_bounds_concurrency(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured_hashes: list[str | None] = []

    def record_password_hash(_password: str, password_hash: str | None) -> bool:
        captured_hashes.append(password_hash)
        return False

    monkeypatch.setattr("app.security.verify_password", record_password_hash)
    assert PasswordVerifier(1).verify("unknown", None) is False
    assert captured_hashes == [DUMMY_PASSWORD_HASH]

    started = Event()
    release = Event()

    def blocking_verify(_password: str, _password_hash: str | None) -> bool:
        started.set()
        release.wait(timeout=2)
        return False

    monkeypatch.setattr("app.security.verify_password", blocking_verify)
    verifier = PasswordVerifier(1)
    worker = Thread(target=lambda: verifier.verify("first", None))
    worker.start()
    assert started.wait(timeout=1)
    with pytest.raises(PasswordVerificationBusy):
        verifier.verify("second", None)
    release.set()
    worker.join(timeout=2)


def test_login_returns_generic_retry_when_bcrypt_slots_are_full(client: TestClient) -> None:
    class BusyPasswordVerifier:
        def verify(self, _password: str, _password_hash: str | None) -> bool:
            raise PasswordVerificationBusy

    client.app.state.password_verifier = BusyPasswordVerifier()
    response = client.post(
        "/api/auth/login",
        json={"email": "anyone@example.com", "password": "wrong-password"},
    )

    assert response.status_code == 429
    assert response.headers["Retry-After"] == "1"
    assert response.json() == {"detail": "login is temporarily busy"}


def test_access_token_is_required_and_refresh_token_cannot_authorize(client: TestClient) -> None:
    tokens = register(client, "types@example.com")
    assert client.get("/api/users/me").status_code == 401
    assert client.get("/api/users/me", headers=auth(tokens["refreshToken"])).status_code == 401


def test_registration_stores_no_password_or_session_until_mailbox_owner_completes(
    client: TestClient,
    mail_sender: FakeMailSender,
) -> None:
    pending = client.post(
        "/api/auth/register",
        json={
            "email": "Pending@Example.com",
            "displayName": "Pending",
        },
    )
    assert pending.status_code == 201
    assert pending.json()["email"] == "pending@example.com"
    assert "accessToken" not in pending.json()
    assert "refreshToken" not in pending.json()

    blocked_login = client.post(
        "/api/auth/login",
        json={"email": "pending@example.com", "password": "correct-horse-battery-staple"},
    )
    assert blocked_login.status_code == 403
    assert blocked_login.json()["detail"]["code"] == "EMAIL_VERIFICATION_REQUIRED"

    verification_token = mail_sender.latest_token_for("pending@example.com")
    assert client.get("/api/users/me", headers=auth(verification_token)).status_code == 401
    with client.app.state.database.session_factory() as db:
        pending_user = db.scalar(select(User).where(User.email == "pending@example.com"))
        assert pending_user is not None and pending_user.password_hash is None
        # Simulate a row created by the vulnerable legacy registration flow.
        pending_user.password_hash = hash_password("attacker-preclaim-password")
        db.commit()

    verified = client.post(
        "/api/auth/verify-email",
        json={
            "token": verification_token,
            "password": "owner-chosen-password",
            "passwordConfirmation": "owner-chosen-password",
        },
    )
    assert verified.status_code == 200
    assert verified.json()["user"]["emailVerifiedAt"] is not None
    assert (
        client.get(
            "/api/users/me",
            headers=auth(verified.json()["accessToken"]),
        ).status_code
        == 200
    )
    with client.app.state.database.session_factory() as db:
        completed = db.scalar(select(User).where(User.email == "pending@example.com"))
        assert completed is not None
        assert verify_password("owner-chosen-password", completed.password_hash)
        assert not verify_password("attacker-preclaim-password", completed.password_hash)
    assert (
        client.post(
            "/api/auth/verify-email",
            json={
                "token": verification_token,
                "password": "another-password",
                "passwordConfirmation": "another-password",
            },
        ).status_code
        == 400
    )
    assert (
        client.post(
            "/api/auth/verify-email",
            json={
                "token": verified.json()["accessToken"],
                "password": "another-password",
                "passwordConfirmation": "another-password",
            },
        ).status_code
        == 400
    )


def test_expired_email_verification_token_is_rejected(
    client: TestClient,
    settings: Settings,
) -> None:
    client.post(
        "/api/auth/register",
        json={
            "email": "expired@example.com",
            "displayName": "Expired",
        },
    )
    with client.app.state.database.session_factory() as db:
        user = db.scalar(select(User).where(User.email == "expired@example.com"))
        assert user is not None
        expired = _jwt_encode(
            settings,
            subject=user.id,
            token_type="email_verification",
            expires_at=utcnow() - timedelta(seconds=1),
            jti="expired-verification-token",
            extra_claims={"email": user.email},
        )
    response = client.post(
        "/api/auth/verify-email",
        json={
            "token": expired,
            "password": "owner-chosen-password",
            "passwordConfirmation": "owner-chosen-password",
        },
    )
    assert response.status_code == 400


def test_registration_completion_validates_password_and_confirmation(
    client: TestClient,
    mail_sender: FakeMailSender,
) -> None:
    legacy_shape = client.post(
        "/api/auth/register",
        json={
            "email": "legacy-shape@example.com",
            "displayName": "Legacy",
            "password": "must-not-be-accepted-here",
        },
    )
    assert legacy_shape.status_code == 422

    pending = client.post(
        "/api/auth/register",
        json={"email": "validation@example.com", "displayName": "Validation"},
    )
    assert pending.status_code == 201
    token = mail_sender.latest_token_for("validation@example.com")
    short = client.post(
        "/api/auth/verify-email",
        json={"token": token, "password": "short", "passwordConfirmation": "short"},
    )
    mismatch = client.post(
        "/api/auth/verify-email",
        json={
            "token": token,
            "password": "first-valid-password",
            "passwordConfirmation": "second-valid-password",
        },
    )
    assert short.status_code == mismatch.status_code == 422
    with client.app.state.database.session_factory() as db:
        user = db.scalar(select(User).where(User.email == "validation@example.com"))
        assert user is not None
        assert user.email_verified_at is None
        assert user.password_hash is None


def test_resend_is_generic_and_persistently_rate_limited(
    client: TestClient,
    settings: Settings,
    mail_sender: FakeMailSender,
) -> None:
    response = client.post(
        "/api/auth/register",
        json={
            "email": "resend@example.com",
            "displayName": "Resend",
        },
    )
    assert response.status_code == 201
    assert response.headers["Retry-After"] == str(settings.email_verification_resend_seconds)
    assert client.app.state.mail_delivery_manager.wait_until_idle(2)
    assert len(mail_sender.messages) == 1
    first_token = mail_sender.latest_token_for("resend@example.com")

    immediate = client.post(
        "/api/auth/resend-verification",
        json={"email": "RESEND@example.com"},
    )
    assert immediate.status_code == 202
    assert immediate.headers["Retry-After"] == str(settings.email_verification_resend_seconds)
    assert len(mail_sender.messages) == 1

    with client.app.state.database.session_factory() as db:
        user = db.scalar(select(User).where(User.email == "resend@example.com"))
        assert user is not None
        user.email_verification_sent_at = utcnow() - timedelta(
            seconds=settings.email_verification_resend_seconds + 1
        )
        db.commit()

    resent = client.post(
        "/api/auth/resend-verification",
        json={"email": "resend@example.com"},
    )
    unknown = client.post(
        "/api/auth/resend-verification",
        json={"email": "missing@example.com"},
    )
    assert resent.status_code == unknown.status_code == 202
    assert resent.json() == unknown.json()
    assert client.app.state.mail_delivery_manager.wait_until_idle(2)
    assert len(mail_sender.messages) == 2
    replacement_token = mail_sender.latest_token_for("resend@example.com")
    assert replacement_token != first_token
    stale = client.post(
        "/api/auth/verify-email",
        json={
            "token": first_token,
            "password": "owner-password-after-resend",
            "passwordConfirmation": "owner-password-after-resend",
        },
    )
    assert stale.status_code == 400
    completed = client.post(
        "/api/auth/verify-email",
        json={
            "token": replacement_token,
            "password": "owner-password-after-resend",
            "passwordConfirmation": "owner-password-after-resend",
        },
    )
    assert completed.status_code == 200


def test_password_reset_is_generic_one_time_and_invalidates_existing_sessions(
    client: TestClient,
    settings: Settings,
    mail_sender: FakeMailSender,
) -> None:
    tokens = register(client, "reset@example.com", "Reset")
    unknown = client.post(
        "/api/auth/request-password-reset",
        json={"email": "missing@example.com"},
    )
    requested = client.post(
        "/api/auth/request-password-reset",
        json={"email": "RESET@example.com"},
    )
    assert requested.status_code == unknown.status_code == 202
    assert requested.json() == unknown.json()
    assert requested.headers["Retry-After"] == str(settings.password_reset_request_seconds)
    assert client.app.state.mail_delivery_manager.wait_until_idle(2)
    assert len(mail_sender.password_reset_messages) == 1
    repeated = client.post(
        "/api/auth/request-password-reset",
        json={"email": "reset@example.com"},
    )
    assert repeated.status_code == 202
    assert len(mail_sender.password_reset_messages) == 1

    reset_token = mail_sender.latest_password_reset_token_for("reset@example.com")
    mismatch = client.post(
        "/api/auth/reset-password",
        json={
            "token": reset_token,
            "password": "new-owner-password",
            "passwordConfirmation": "different-password",
        },
    )
    assert mismatch.status_code == 422
    completed = client.post(
        "/api/auth/reset-password",
        json={
            "token": reset_token,
            "password": "new-owner-password",
            "passwordConfirmation": "new-owner-password",
        },
    )
    assert completed.status_code == 200
    assert client.get("/api/users/me", headers=auth(tokens["accessToken"])).status_code == 401
    assert (
        client.post(
            "/api/auth/refresh",
            json={"refreshToken": tokens["refreshToken"]},
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/api/auth/login",
            json={"email": "reset@example.com", "password": "correct-horse-battery-staple"},
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/api/auth/login",
            json={"email": "reset@example.com", "password": "new-owner-password"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/auth/reset-password",
            json={
                "token": reset_token,
                "password": "replay-password",
                "passwordConfirmation": "replay-password",
            },
        ).status_code
        == 400
    )


def test_password_reset_smtp_failure_is_generic_and_throttled(
    client: TestClient,
    settings: Settings,
) -> None:
    register(client, "reset-timeout@example.com")

    class FailingResetSender:
        attempts = 0

        def send_password_reset(self, message: object) -> None:
            self.attempts += 1
            raise MailDeliveryError(f"timeout: {message!r}")

    sender = FailingResetSender()
    original_manager = client.app.state.mail_delivery_manager
    replacement = MailDeliveryManager(sender, worker_count=1, queue_capacity=4)
    replacement.start()
    client.app.state.mail_delivery_manager = replacement
    try:
        first = client.post(
            "/api/auth/request-password-reset",
            json={"email": "reset-timeout@example.com"},
        )
        second = client.post(
            "/api/auth/request-password-reset",
            json={"email": "reset-timeout@example.com"},
        )
        assert first.status_code == second.status_code == 202
        assert first.json() == second.json()
        assert first.headers["Retry-After"] == str(settings.password_reset_request_seconds)
        assert replacement.wait_until_idle(2)
        assert sender.attempts == 1
    finally:
        replacement.close(2)
        client.app.state.mail_delivery_manager = original_manager


def test_google_only_account_does_not_receive_password_reset_email(
    client: TestClient,
    mail_sender: FakeMailSender,
) -> None:
    assert client.post("/api/auth/google", json={"idToken": "valid-google-token"}).status_code == 200
    response = client.post(
        "/api/auth/request-password-reset",
        json={"email": "google@example.com"},
    )
    assert response.status_code == 202
    assert mail_sender.password_reset_messages == []


def test_google_verified_email_recovers_unverified_preclaim_and_invalidates_credentials(
    client: TestClient,
    settings: Settings,
    mail_sender: FakeMailSender,
) -> None:
    registered = client.post(
        "/api/auth/register",
        json={
            "email": "victim@example.com",
            "displayName": "Attacker Name",
        },
    )
    assert registered.status_code == 201
    old_verification_token = mail_sender.latest_token_for("victim@example.com")

    with client.app.state.database.session_factory() as db:
        user = db.scalar(select(User).where(User.email == "victim@example.com"))
        assert user is not None
        user.password_hash = hash_password("legacy-attacker-password")
        stale_access = _jwt_encode(
            settings,
            subject=user.id,
            token_type="access",
            expires_at=utcnow() + timedelta(minutes=5),
            jti="stale-access",
            extra_claims={"gen": user.auth_generation},
        )
        refresh_jti = "stale-refresh-session"
        db.add(
            RefreshSession(
                user_id=user.id,
                token_hash=hashlib.sha256(refresh_jti.encode()).digest(),
                expires_at=utcnow() + timedelta(days=1),
            )
        )
        db.commit()
        preclaim_id = user.id

    verifier = client.app.state.google_verifier
    assert isinstance(verifier, FakeGoogleVerifier)
    verifier.identities["victim-google-token"] = GoogleIdentity(
        subject="victim-google-subject",
        email="victim@example.com",
        display_name="Victim",
        email_verified=True,
    )
    recovered = client.post("/api/auth/google", json={"idToken": "victim-google-token"})
    assert recovered.status_code == 200
    assert recovered.json()["user"]["id"] == preclaim_id
    assert recovered.json()["user"]["displayName"] == "Victim"

    with client.app.state.database.session_factory() as db:
        user = db.get(User, preclaim_id)
        assert user is not None
        assert user.google_subject == "victim-google-subject"
        assert user.password_hash is None
        assert user.email_verified_at is not None
        assert user.auth_generation == 2
        assert (
            db.scalar(
                select(func.count()).select_from(RefreshSession).where(RefreshSession.user_id == preclaim_id)
            )
            == 1
        )
        assert (
            db.scalar(
                select(RefreshSession).where(
                    RefreshSession.token_hash == hashlib.sha256(refresh_jti.encode()).digest()
                )
            )
            is None
        )

    assert client.get("/api/users/me", headers=auth(stale_access)).status_code == 401
    assert (
        client.post(
            "/api/auth/login",
            json={"email": "victim@example.com", "password": "legacy-attacker-password"},
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/api/auth/verify-email",
            json={
                "token": old_verification_token,
                "password": "owner-chosen-password",
                "passwordConfirmation": "owner-chosen-password",
            },
        ).status_code
        == 400
    )


def test_conflicting_google_subject_is_rejected_without_mutating_either_account(
    client: TestClient,
) -> None:
    google = client.post("/api/auth/google", json={"idToken": "valid-google-token"})
    assert google.status_code == 200
    pending = client.post(
        "/api/auth/register",
        json={
            "email": "other@example.com",
            "displayName": "Other",
        },
    )
    assert pending.status_code == 201

    verifier = client.app.state.google_verifier
    assert isinstance(verifier, FakeGoogleVerifier)
    verifier.identities["conflicting-google-token"] = GoogleIdentity(
        subject="google-subject-1",
        email="other@example.com",
        display_name="Conflict",
        email_verified=True,
    )
    conflict = client.post("/api/auth/google", json={"idToken": "conflicting-google-token"})
    assert conflict.status_code == 409

    with client.app.state.database.session_factory() as db:
        original = db.get(User, google.json()["user"]["id"])
        preclaim = db.scalar(select(User).where(User.email == "other@example.com"))
        assert original is not None and original.email == "google@example.com"
        assert preclaim is not None and preclaim.google_subject is None
        assert preclaim.password_hash is None


def test_registration_mail_failure_is_generic_and_still_throttled(settings: Settings) -> None:
    class FailingMailSender:
        attempts = 0

        def send_email_verification(self, message: EmailVerificationMessage) -> None:
            self.attempts += 1
            raise MailDeliveryError(f"could not send to {message.recipient}")

    sender = FailingMailSender()
    with TestClient(
        create_app(
            settings,
            google_verifier=FakeGoogleVerifier(),
            mail_sender=sender,
        )
    ) as test_client:
        response = test_client.post(
            "/api/auth/register",
            json={
                "email": "mailer-down@example.com",
                "displayName": "Mailer Down",
            },
        )
        assert response.status_code == 201
        assert "accessToken" not in response.json()
        repeated = test_client.post(
            "/api/auth/register",
            json={"email": "mailer-down@example.com", "displayName": "Repeated"},
        )
        assert repeated.status_code == 201
        assert repeated.json() == response.json()
        resend = test_client.post(
            "/api/auth/resend-verification",
            json={"email": "mailer-down@example.com"},
        )
        assert resend.status_code == 202
        assert resend.headers["Retry-After"] == str(settings.email_verification_resend_seconds)
        assert test_client.app.state.mail_delivery_manager.wait_until_idle(2)
        assert sender.attempts == 1
        blocked = test_client.post(
            "/api/auth/login",
            json={
                "email": "mailer-down@example.com",
                "password": "correct-horse-battery-staple",
            },
        )
        assert blocked.status_code == 403


def test_group_invite_waits_for_target_email_verification(
    client: TestClient,
    mail_sender: FakeMailSender,
) -> None:
    owner = register(client, "invite-owner@example.com", "Owner")
    group = client.post(
        "/api/groups",
        headers=auth(owner["accessToken"]),
        json={"name": "Verified members", "description": ""},
    ).json()
    pending = client.post(
        "/api/auth/register",
        json={
            "email": "invitee@example.com",
            "displayName": "Invitee",
        },
    )
    assert pending.status_code == 201

    def invite() -> Response:
        return client.post(
            f"/api/groups/{group['id']}/members",
            headers=auth(owner["accessToken"]),
            json={"email": "invitee@example.com", "role": "member"},
        )

    assert invite().status_code == 409
    verified = client.post(
        "/api/auth/verify-email",
        json={
            "token": mail_sender.latest_token_for("invitee@example.com"),
            "password": "correct-horse-battery-staple",
            "passwordConfirmation": "correct-horse-battery-staple",
        },
    )
    assert verified.status_code == 200
    assert invite().status_code == 201


def test_link_preview_is_non_consuming_and_owner_confirms_display_name(
    client: TestClient, mail_sender: FakeMailSender
) -> None:
    address = "ensemble-mate@example.com"
    return_id = "c9200f67-b676-4061-9b75-cd0577461913"
    request = client.post(
        "/api/auth/register", json={"email": address, "displayName": "Initial", "returnId": return_id}
    )
    assert request.status_code == 201
    assert int(request.headers["retry-after"]) > 0
    token = mail_sender.latest_token_for(address)
    path = "/api/auth/email-link"
    payload = {"kind": "registration", "token": token}
    first = client.post(path, json=payload)
    assert first.headers["cache-control"] == "no-store"
    assert first.json()["maskedEmail"] == "e***@example.com"
    assert first.json()["returnId"] == return_id
    assert first.json()["displayName"] == "Initial"
    assert address not in first.text
    assert client.post(path, json=payload).json() == first.json()
    assert client.post(path, json={**payload, "kind": "password-reset"}).status_code == 400
    password = "piano-player"
    confirm = {
        "token": token,
        "password": password,
        "passwordConfirmation": password,
        "displayName": "  Final  ",
    }
    result = client.post("/api/auth/verify-email", json=confirm)
    assert result.status_code == 200
    assert result.json()["user"]["displayName"] == "Final"
    assert result.json()["user"]["id"] == first.json()["userId"]
    assert client.post(path, json=payload).status_code == 400
    assert client.post("/api/auth/request-password-reset", json={"email": address}).status_code == 202
    reset = mail_sender.latest_password_reset_token_for(address)
    payload = {"kind": "password-reset", "token": reset}
    preview = client.post(path, json=payload).json()
    assert preview["userId"] == first.json()["userId"]
    assert preview["displayName"] is None
    assert (
        client.post(
            "/api/auth/reset-password",
            json={
                "token": reset,
                "password": password,
                "passwordConfirmation": password,
            },
        ).status_code
        == 200
    )
    assert client.post(path, json=payload).status_code == 400


def test_sso_me_refreshes_only_profile_and_rejects_email_conflict(
    settings: Settings,
    mail_sender: FakeMailSender,
) -> None:
    with TestClient(
        create_app(
            managed_sso_settings(settings), google_verifier=FakeGoogleVerifier(), mail_sender=mail_sender
        )
    ) as client:
        alpha = client.post("/api/auth/sso", headers=sso_headers("alpha", "alpha@example.com")).json()
        assert (
            client.post("/api/auth/sso", headers=sso_headers("beta", "beta@example.com")).status_code == 200
        )
        bearer = auth(alpha["accessToken"])
        changed = {**bearer, **sso_headers("alpha", "changed@example.com", display_name="New name")}
        profile = client.get("/api/users/me", headers=changed)
        assert profile.status_code == 200
        assert profile.json()["id"] == alpha["user"]["id"]
        assert profile.json()["email"] == "changed@example.com"
        assert profile.json()["displayName"] == "New name"
        collision = {**bearer, **sso_headers("alpha", "beta@example.com")}
        assert client.get("/api/users/me", headers=collision).status_code == 409
        assert client.get("/api/users/me", headers=changed).json() == profile.json()
        assert client.post(
            "/api/auth/email-link", json={"kind": "registration", "token": "expired"}
        ).status_code in (403, 404)
