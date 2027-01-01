from __future__ import annotations

import hashlib
import json
import secrets
import uuid
from datetime import datetime, timedelta
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request, Response, status
from pydantic import EmailStr, TypeAdapter, ValidationError
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError

from ..dependencies import AppSettings, CurrentUser, DbSession
from ..mailer import (
    AccountDeletionMessage,
    EmailVerificationMessage,
    MailDeliveryManager,
    PasswordResetMessage,
)
from ..models import (
    Annotation,
    DeviceCalibration,
    Group,
    GroupMember,
    PracticeLog,
    Project,
    RefreshSession,
    RepertoireItem,
    Score,
    Todo,
    User,
    utcnow,
)
from ..schemas import (
    DeletionGroup,
    DeletionResolution,
    DeletionResolutionIn,
    DeletionReview,
    EmailLinkIn,
    EmailLinkPreview,
    EmailVerificationCompleteIn,
    EmailVerificationPendingOut,
    EmailVerificationResendIn,
    GoogleLoginIn,
    LoginIn,
    MessageOut,
    PasswordResetCompleteIn,
    PasswordResetRequestIn,
    RefreshIn,
    RegisterIn,
    TokenPairOut,
    UserDeleteIn,
    UserOut,
    UserUpdate,
)
from ..security import (
    GoogleTokenVerifier,
    PasswordVerificationBusy,
    PasswordVerifier,
    TokenError,
    create_account_delete_token,
    create_email_verification_token,
    create_password_reset_token,
    create_token_pair,
    decode_account_delete_token,
    decode_email_verification_token,
    decode_password_reset_token,
    hash_password,
    normalize_email,
    revoke_refresh_token,
    rotate_refresh_token,
    verify_password,
)
from ..serializers import user_out
from ..sso import trusted_sso_subject
from .storage_cleanup import enqueue_score_cleanup

router = APIRouter(prefix="/api/auth", tags=["auth"])
users_router = APIRouter(prefix="/api/users", tags=["users"])

VERIFICATION_REQUIRED_DETAIL = {
    "code": "EMAIL_VERIFICATION_REQUIRED",
    "message": "Verify your email before signing in.",
}
RESEND_MESSAGE = "If an unverified account exists, a verification email has been sent."
REGISTRATION_MESSAGE = "If this address can be registered, a completion email has been sent."
PASSWORD_RESET_MESSAGE = "If a password account exists, a reset email has been sent."
ACCOUNT_DELETE_MESSAGE = "If eligible, an account deletion confirmation email has been sent."
EMAIL_WORKFLOWS_DISABLED = "Application email account workflows are disabled for this deployment."
PUBLIC_ENROLLMENT_DISABLED = "Public account enrollment is disabled for this deployment."
LOCAL_AUTH_DISABLED = "Local account authentication is disabled; use portfolio single sign-on."
SSO_IDENTITY_INVALID = "Single sign-on identity is missing or invalid."
SSO_IDENTITY_NOT_PROVISIONED = "Single sign-on identity is not provisioned for this application."
SSO_IDENTITY_CONFLICT = "Single sign-on identity conflicts with an existing application account."
EMAIL_ADAPTER = TypeAdapter(EmailStr)


def _require_public_email_workflows(settings: AppSettings) -> None:
    if not settings.public_email_workflows_enabled:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=EMAIL_WORKFLOWS_DISABLED,
        )


def _require_public_enrollment(settings: AppSettings) -> None:
    if not settings.public_email_workflows_enabled:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=PUBLIC_ENROLLMENT_DISABLED,
        )


def _require_local_account_authentication(settings: AppSettings) -> None:
    if settings.sso_enabled:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=LOCAL_AUTH_DISABLED,
        )


def _lock_owned_groups_and_scores(db: DbSession, user_id: str) -> tuple[list[Group], list[Score]]:
    owner_group_ids = db.scalars(
        select(GroupMember.group_id)
        .where(GroupMember.user_id == user_id, GroupMember.role == "owner")
        .order_by(GroupMember.group_id)
        .with_for_update()
    ).all()
    if not owner_group_ids:
        return [], []
    groups = db.scalars(
        select(Group).where(Group.id.in_(owner_group_ids)).order_by(Group.id).with_for_update()
    ).all()
    projects = db.scalars(
        select(Project).where(Project.group_id.in_(owner_group_ids)).order_by(Project.id).with_for_update()
    ).all()
    if not projects:
        return list(groups), []
    project_ids = [project.id for project in projects]
    repertoire = db.scalars(
        select(RepertoireItem)
        .where(RepertoireItem.project_id.in_(project_ids))
        .order_by(RepertoireItem.id)
        .with_for_update()
    ).all()
    if not repertoire:
        return list(groups), []
    repertoire_ids = [item.id for item in repertoire]
    scores = db.scalars(
        select(Score)
        .where(Score.repertoire_id.in_(repertoire_ids))
        .order_by(Score.storage_key)
        .with_for_update()
    ).all()
    return list(groups), list(scores)


def _token_response(db: DbSession, settings: AppSettings, user: User) -> TokenPairOut:
    access, refresh, expires_in = create_token_pair(db, settings, user)
    return TokenPairOut(
        access_token=access,
        refresh_token=refresh,
        expires_in=expires_in,
        user=user_out(user),
    )


def _cooldown_elapsed(attempted_at: datetime | None, seconds: int) -> bool:
    if attempted_at is None:
        return True
    timestamp = attempted_at
    if timestamp.tzinfo is None:
        timestamp = timestamp.replace(tzinfo=utcnow().tzinfo)
    return utcnow() - timestamp >= timedelta(seconds=seconds)


def _deliver_verification_attempt(
    request: Request,
    db: DbSession,
    settings: AppSettings,
    user: User,
    return_id: str | None = None,
) -> None:
    # Commit the attempt before touching SMTP. A timeout or provider error must not
    # let a caller bypass the per-email cooldown with unlimited retries. Rotating
    # the generation also makes every previously issued completion link unusable.
    user.email_verification_sent_at = utcnow()
    user.auth_generation += 1
    db.execute(delete(RefreshSession).where(RefreshSession.user_id == user.id))
    token = create_email_verification_token(settings, user, return_id)
    db.commit()
    base_url = settings.web_app_base_url.rstrip("/")
    verification_url = f"{base_url}/login#verificationToken={quote(token, safe='')}"
    manager: MailDeliveryManager = request.app.state.mail_delivery_manager
    manager.enqueue_email_verification(
        EmailVerificationMessage(
            recipient=user.email,
            display_name=user.display_name,
            verification_url=verification_url,
            expires_minutes=settings.email_verification_minutes,
        )
    )


def _deliver_password_reset_attempt(
    request: Request,
    db: DbSession,
    settings: AppSettings,
    user: User,
) -> None:
    user.password_reset_sent_at = utcnow()
    db.commit()
    token = create_password_reset_token(settings, user)
    reset_url = f"{settings.web_app_base_url.rstrip('/')}/login#passwordResetToken={quote(token, safe='')}"
    manager: MailDeliveryManager = request.app.state.mail_delivery_manager
    manager.enqueue_password_reset(
        PasswordResetMessage(
            recipient=user.email,
            display_name=user.display_name,
            reset_url=reset_url,
            expires_minutes=settings.password_reset_minutes,
        )
    )


def _deliver_account_delete_attempt(
    request: Request,
    db: DbSession,
    settings: AppSettings,
    user: User,
) -> None:
    user.account_delete_sent_at = utcnow()
    db.commit()
    token = create_account_delete_token(settings, user)
    deletion_url = (
        f"{settings.web_app_base_url.rstrip('/')}/settings#accountDeleteToken={quote(token, safe='')}"
    )
    manager: MailDeliveryManager = request.app.state.mail_delivery_manager
    manager.enqueue_account_deletion(
        AccountDeletionMessage(
            recipient=user.email,
            display_name=user.display_name,
            deletion_url=deletion_url,
            expires_minutes=settings.account_delete_minutes,
        )
    )


@router.post(
    "/register",
    response_model=EmailVerificationPendingOut,
    status_code=status.HTTP_201_CREATED,
)
def register(
    body: RegisterIn,
    request: Request,
    response: Response,
    db: DbSession,
    settings: AppSettings,
) -> EmailVerificationPendingOut:
    _require_local_account_authentication(settings)
    _require_public_enrollment(settings)
    _require_public_email_workflows(settings)
    email = normalize_email(str(body.email))
    response.headers["Retry-After"] = str(settings.email_verification_resend_seconds)
    user = db.scalar(select(User).where(User.email == email).with_for_update())
    if user is None:
        user = User(email=email, display_name=body.display_name, password_hash=None)
        db.add(user)
        try:
            db.commit()
            db.refresh(user)
        except IntegrityError:
            db.rollback()
            user = db.scalar(select(User).where(User.email == email).with_for_update())
            if user is None:
                raise
    if (
        user.is_active
        and user.email_verified_at is None
        and _cooldown_elapsed(
            user.email_verification_sent_at,
            settings.email_verification_resend_seconds,
        )
    ):
        # Change the draft only when we replace its link, never during cooldown or after verification.
        user.display_name = body.display_name
        _deliver_verification_attempt(
            request, db, settings, user, str(body.return_id) if body.return_id else None
        )
    return EmailVerificationPendingOut(
        email=email,
        expires_in=settings.email_verification_minutes * 60,
        message=REGISTRATION_MESSAGE,
    )


def _email_link_user(
    db: DbSession, settings: AppSettings, token: str, *, registration: bool, lock: bool = True
) -> tuple[User, str | None]:
    return_id: str | None = None
    detail = (
        "invalid or expired verification token" if registration else "invalid or expired password reset token"
    )
    try:
        if registration:
            user_id, email, generation, return_id = decode_email_verification_token(settings, token)
        else:
            user_id, email, generation = decode_password_reset_token(settings, token)
    except TokenError as exc:
        raise HTTPException(status_code=400, detail=detail) from exc
    query = select(User).where(User.id == user_id)
    user = db.scalar(query.with_for_update() if lock else query)
    if user is None or not user.is_active or user.email != email or user.auth_generation != generation:
        raise HTTPException(status_code=400, detail=detail)
    if registration and user.email_verified_at is not None:
        raise HTTPException(status_code=409, detail="email is already verified")
    if not registration and (user.email_verified_at is None or user.password_hash is None):
        raise HTTPException(status_code=400, detail=detail)
    return user, return_id


@router.post("/email-link", response_model=EmailLinkPreview)
def preview_email_link(
    body: EmailLinkIn, db: DbSession, settings: AppSettings, response: Response
) -> EmailLinkPreview:
    _require_local_account_authentication(settings)
    response.headers["Cache-Control"] = "no-store"
    registration = body.kind == "registration"
    user, return_id = _email_link_user(db, settings, body.token, registration=registration, lock=False)
    local, domain = user.email.rsplit("@", 1)
    return EmailLinkPreview(
        return_id=uuid.UUID(return_id) if return_id else None,
        user_id=user.id,
        masked_email=f"{local[:1]}***@{domain}",
        display_name=user.display_name if registration else None,
    )


@router.post("/verify-email", response_model=TokenPairOut)
def verify_email(
    body: EmailVerificationCompleteIn,
    db: DbSession,
    settings: AppSettings,
) -> TokenPairOut:
    _require_local_account_authentication(settings)
    user, _ = _email_link_user(db, settings, body.token, registration=True)
    if body.display_name is not None:
        user.display_name = body.display_name
    # Always replace a legacy pre-verification credential. Mailbox ownership, not
    # whoever first submitted the address, chooses the account password.
    user.password_hash = hash_password(body.password)
    user.email_verified_at = utcnow()
    user.email_verification_sent_at = None
    user.auth_generation += 1
    db.execute(delete(RefreshSession).where(RefreshSession.user_id == user.id))
    db.commit()
    db.refresh(user)
    return _token_response(db, settings, user)


@router.post(
    "/resend-verification",
    response_model=MessageOut,
    status_code=status.HTTP_202_ACCEPTED,
)
def resend_verification(
    body: EmailVerificationResendIn,
    request: Request,
    response: Response,
    db: DbSession,
    settings: AppSettings,
) -> MessageOut:
    _require_local_account_authentication(settings)
    _require_public_email_workflows(settings)
    response.headers["Retry-After"] = str(settings.email_verification_resend_seconds)
    email = normalize_email(str(body.email))
    user = db.scalar(select(User).where(User.email == email).with_for_update())
    if user is None or not user.is_active or user.email_verified_at is not None:
        return MessageOut(message=RESEND_MESSAGE)
    if not _cooldown_elapsed(
        user.email_verification_sent_at,
        settings.email_verification_resend_seconds,
    ):
        return MessageOut(message=RESEND_MESSAGE)
    _deliver_verification_attempt(
        request, db, settings, user, str(body.return_id) if body.return_id else None
    )
    return MessageOut(message=RESEND_MESSAGE)


@router.post(
    "/request-password-reset",
    response_model=MessageOut,
    status_code=status.HTTP_202_ACCEPTED,
)
def request_password_reset(
    body: PasswordResetRequestIn,
    request: Request,
    response: Response,
    db: DbSession,
    settings: AppSettings,
) -> MessageOut:
    _require_local_account_authentication(settings)
    _require_public_email_workflows(settings)
    response.headers["Retry-After"] = str(settings.password_reset_request_seconds)
    user = db.scalar(select(User).where(User.email == normalize_email(str(body.email))).with_for_update())
    if (
        user is None
        or not user.is_active
        or user.email_verified_at is None
        or user.password_hash is None
        or not _cooldown_elapsed(
            user.password_reset_sent_at,
            settings.password_reset_request_seconds,
        )
    ):
        return MessageOut(message=PASSWORD_RESET_MESSAGE)
    _deliver_password_reset_attempt(request, db, settings, user)
    return MessageOut(message=PASSWORD_RESET_MESSAGE)


@router.post("/reset-password", response_model=MessageOut)
def reset_password(
    body: PasswordResetCompleteIn,
    db: DbSession,
    settings: AppSettings,
) -> MessageOut:
    _require_local_account_authentication(settings)
    user, _ = _email_link_user(db, settings, body.token, registration=False)
    user.password_hash = hash_password(body.password)
    user.password_reset_sent_at = None
    user.auth_generation += 1
    db.execute(delete(RefreshSession).where(RefreshSession.user_id == user.id))
    db.commit()
    return MessageOut(message="password reset complete")


@router.post("/login", response_model=TokenPairOut)
def login(
    body: LoginIn,
    request: Request,
    db: DbSession,
    settings: AppSettings,
) -> TokenPairOut:
    _require_local_account_authentication(settings)
    user = db.scalar(select(User).where(User.email == normalize_email(str(body.email))))
    password_verifier: PasswordVerifier = request.app.state.password_verifier
    comparable_hash = (
        user.password_hash
        if user is not None and user.is_active and user.email_verified_at is not None
        else None
    )
    try:
        credentials_valid = password_verifier.verify(body.password, comparable_hash)
    except PasswordVerificationBusy as exc:
        raise HTTPException(
            status_code=429,
            detail="login is temporarily busy",
            headers={"Retry-After": "1"},
        ) from exc
    if user is None or not user.is_active:
        raise HTTPException(status_code=401, detail="invalid email or password")
    if user.email_verified_at is None:
        raise HTTPException(status_code=403, detail=VERIFICATION_REQUIRED_DETAIL)
    if not credentials_valid:
        raise HTTPException(status_code=401, detail="invalid email or password")
    return _token_response(db, settings, user)


@router.post("/google", response_model=TokenPairOut)
def google_login(body: GoogleLoginIn, request: Request, db: DbSession, settings: AppSettings) -> TokenPairOut:
    _require_local_account_authentication(settings)
    _require_public_enrollment(settings)
    if not settings.google_client_id:
        raise HTTPException(status_code=503, detail="Google OAuth is not configured")
    verifier: GoogleTokenVerifier = request.app.state.google_verifier
    identity = verifier.verify(body.id_token, settings.google_client_id)
    if not identity.email_verified:
        raise HTTPException(status_code=401, detail="Google account email is not verified")
    email = normalize_email(identity.email)
    subject_user = db.scalar(select(User).where(User.google_subject == identity.subject).with_for_update())
    email_user = db.scalar(select(User).where(User.email == email).with_for_update())
    if subject_user is not None and email_user is not None and subject_user.id != email_user.id:
        raise HTTPException(status_code=409, detail="Google identity conflicts with an existing account")
    user = subject_user or email_user
    if user is None:
        user = User(
            email=email,
            display_name=identity.display_name,
            google_subject=identity.subject,
            email_verified_at=utcnow(),
        )
        db.add(user)
    elif not user.is_active:
        raise HTTPException(status_code=401, detail="inactive or missing user")
    elif user.google_subject not in (None, identity.subject):
        raise HTTPException(status_code=409, detail="email belongs to another Google identity")
    else:
        was_unverified_preclaim = user.email_verified_at is None
        if was_unverified_preclaim:
            user.password_hash = None
            user.display_name = identity.display_name
            user.auth_generation += 1
            db.execute(delete(RefreshSession).where(RefreshSession.user_id == user.id))
        user.google_subject = identity.subject
        user.email = email
        user.email_verified_at = utcnow()
        user.email_verification_sent_at = None
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Google identity conflicts with an existing account",
        ) from exc
    db.refresh(user)
    return _token_response(db, settings, user)


def _trusted_profile(request: Request, remote_user: str) -> tuple[str, str]:
    remote_email = request.headers.get("Remote-Email", "").strip()
    if not remote_email:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=SSO_IDENTITY_INVALID)
    try:
        email = normalize_email(str(EMAIL_ADAPTER.validate_python(remote_email)))
    except ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=SSO_IDENTITY_INVALID,
        ) from exc
    remote_name = request.headers.get("Remote-Name", "").strip()
    display_name = (
        remote_name
        if remote_name
        and len(remote_name) <= 120
        and not any(ord(character) < 32 or ord(character) == 127 for character in remote_name)
        else remote_user[:120]
    )
    return email, display_name


@router.post(
    "/sso",
    response_model=TokenPairOut,
    summary="Exchange a trusted portfolio SSO identity",
    description=(
        "Edge-only exchange. The portfolio proxy injects a stable subject, verified email, "
        "and an application-specific edge secret; browser clients must not construct these headers."
    ),
    responses={
        401: {"description": "Trusted edge identity is missing or invalid."},
        403: {"description": "The matched application account is inactive or not provisioned."},
        409: {"description": "The stable subject and email resolve to conflicting accounts."},
    },
)
def sso_login(request: Request, db: DbSession, settings: AppSettings) -> TokenPairOut:
    if not settings.sso_enabled:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")

    remote_user = trusted_sso_subject(request, settings)
    assert remote_user is not None
    email, display_name = _trusted_profile(request, remote_user)

    subject_user = db.scalar(select(User).where(User.sso_subject == remote_user).with_for_update())
    email_user = db.scalar(select(User).where(User.email == email).with_for_update())
    if subject_user is not None:
        if email_user is not None and email_user.id != subject_user.id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=SSO_IDENTITY_CONFLICT,
            )
        if not subject_user.is_active:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=SSO_IDENTITY_NOT_PROVISIONED,
            )
        user = subject_user
        # The stable subject is authoritative. A central email/name update is
        # safe only while the new email is not owned by another local identity.
        # Re-project every linked account into SSO-only credentials. This also
        # repairs legacy/manual drift without leaving its bearer sessions usable.
        if user.password_hash is not None or user.google_subject is not None:
            user.password_hash = None
            user.google_subject = None
            user.auth_generation += 1
            db.execute(delete(RefreshSession).where(RefreshSession.user_id == user.id))
        user.email = email
        user.display_name = display_name
    elif email_user is not None:
        if email_user.sso_subject is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=SSO_IDENTITY_CONFLICT,
            )
        if not email_user.is_active:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=SSO_IDENTITY_NOT_PROVISIONED,
            )
        # One-time legacy-owner link. Email is unique in the database and both
        # rows are locked, so an ambiguous or racing link fails at commit.
        user = email_user
        user.sso_subject = remote_user
        user.password_hash = None
        user.google_subject = None
        user.auth_generation += 1
        db.execute(delete(RefreshSession).where(RefreshSession.user_id == user.id))
        user.display_name = display_name
    elif settings.sso_enabled:
        user = User(
            email=email,
            display_name=display_name,
            password_hash=None,
            google_subject=None,
            sso_subject=remote_user,
            email_verified_at=utcnow(),
            is_active=True,
        )
        db.add(user)
    else:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=SSO_IDENTITY_NOT_PROVISIONED,
        )
    if user.email_verified_at is None:
        user.email_verified_at = utcnow()
        user.email_verification_sent_at = None
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=SSO_IDENTITY_CONFLICT,
        ) from exc
    db.refresh(user)
    return _token_response(db, settings, user)


@router.post("/refresh", response_model=TokenPairOut)
def refresh(
    body: RefreshIn,
    request: Request,
    db: DbSession,
    settings: AppSettings,
) -> TokenPairOut:
    request_subject = trusted_sso_subject(request, settings)
    user, access, refresh_token, expires_in = rotate_refresh_token(
        db,
        settings,
        body.refresh_token,
        expected_sso_subject=request_subject,
    )
    return TokenPairOut(
        access_token=access,
        refresh_token=refresh_token,
        expires_in=expires_in,
        user=user_out(user),
    )


@router.post("/logout", response_model=MessageOut)
def logout(
    body: RefreshIn,
    request: Request,
    db: DbSession,
    settings: AppSettings,
) -> MessageOut:
    request_subject = trusted_sso_subject(request, settings)
    revoke_refresh_token(
        db,
        settings,
        body.refresh_token,
        expected_sso_subject=request_subject,
    )
    return MessageOut(message="logged out")


@users_router.get("/me", response_model=UserOut)
def me(request: Request, user: CurrentUser, settings: AppSettings, db: DbSession) -> UserOut:
    # CurrentUser has already checked the edge secret, grant and stable subject.
    # Reuse this session instead of minting a fresh token to update display fields.
    if settings.sso_enabled and user.sso_subject and request.headers.get("Remote-Email"):
        email, name = _trusted_profile(request, user.sso_subject)
        if not request.headers.get("Remote-Name", "").strip():
            name = user.display_name
        if (user.email, user.display_name) != (email, name):
            if db.scalar(select(User.id).where(User.email == email, User.id != user.id)):
                raise HTTPException(status_code=409, detail=SSO_IDENTITY_CONFLICT)
            user.email = email
            user.display_name = name
            try:
                db.commit()
            except IntegrityError as exc:
                db.rollback()
                raise HTTPException(status_code=409, detail=SSO_IDENTITY_CONFLICT) from exc
            db.refresh(user)
    return user_out(user)


@users_router.patch("/me", response_model=UserOut)
def update_me(body: UserUpdate, db: DbSession, user: CurrentUser) -> UserOut:
    user.display_name = body.display_name
    db.commit()
    db.refresh(user)
    return user_out(user)


@users_router.post(
    "/me/delete-challenge",
    response_model=MessageOut,
    status_code=status.HTTP_202_ACCEPTED,
)
def request_account_delete_challenge(
    request: Request,
    response: Response,
    db: DbSession,
    settings: AppSettings,
    user: CurrentUser,
) -> MessageOut:
    _require_local_account_authentication(settings)
    _require_public_email_workflows(settings)
    response.headers["Retry-After"] = str(settings.account_delete_request_seconds)
    account = db.scalar(select(User).where(User.id == user.id).with_for_update())
    if (
        account is None
        or not account.is_active
        or account.email_verified_at is None
        or account.password_hash is not None
        or account.google_subject is None
        or not _cooldown_elapsed(
            account.account_delete_sent_at,
            settings.account_delete_request_seconds,
        )
    ):
        return MessageOut(message=ACCOUNT_DELETE_MESSAGE)
    _deliver_account_delete_attempt(request, db, settings, account)
    return MessageOut(message=ACCOUNT_DELETE_MESSAGE)


def _review_digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _deletion_scope(db: DbSession, user_id: str, *, lock: bool = False) -> tuple[list[DeletionGroup], str]:
    visible = db.execute(
        select(Group.id, Group.name, GroupMember.role)
        .join(GroupMember, GroupMember.group_id == Group.id)
        .where(GroupMember.user_id == user_id)
        .order_by(Group.id)
    ).all()
    owned = [group_id for group_id, _, role in visible if role == "owner"]
    members_query = (
        select(GroupMember.group_id, GroupMember.user_id)
        .where(GroupMember.group_id.in_(owned))
        .order_by(GroupMember.group_id, GroupMember.user_id)
    )
    if lock:
        members_query = members_query.with_for_update()
    membership = db.execute(members_query).all()
    projects = db.execute(
        select(Project.group_id, Project.id).where(Project.group_id.in_(owned)).order_by(Project.id)
    ).all()
    scores = db.execute(
        select(Project.group_id, Score.id)
        .join(RepertoireItem, RepertoireItem.project_id == Project.id)
        .join(Score, Score.repertoire_id == RepertoireItem.id)
        .where(Project.group_id.in_(owned))
        .order_by(Score.id)
    ).all()

    def by_group(rows: list[tuple[str, str]]) -> dict[str, list[str]]:
        result: dict[str, list[str]] = {}
        for group_id, resource_id in rows:
            result.setdefault(group_id, []).append(resource_id)
        return result

    member_ids = by_group([(str(group), str(member)) for group, member in membership])
    project_ids = by_group([(str(group), str(project)) for group, project in projects])
    score_ids = by_group([(str(group), str(score)) for group, score in scores])
    joined = [group_id for group_id, _, role in visible if role != "owner"]
    notes: dict[tuple[str, str], int] = {}
    log_counts: dict[str, int] = {}
    task_counts: dict[str, int] = {}
    if joined:
        # Report only this member's contributions. A task by anyone can be
        # detached from a departing author's log, but is never counted twice.
        for group_id, scope_name, count in db.execute(
            select(Project.group_id, Annotation.scope, func.count(Annotation.id))
            .join(RepertoireItem, RepertoireItem.project_id == Project.id)
            .join(Score, Score.repertoire_id == RepertoireItem.id)
            .join(Annotation, Annotation.score_id == Score.id)
            .where(Project.group_id.in_(joined), Annotation.author_id == user_id)
            .group_by(Project.group_id, Annotation.scope)
        ):
            notes[group_id, scope_name] = count
        for group_id, logs, tasks in db.execute(
            select(Project.group_id, func.count(PracticeLog.id.distinct()), func.count(Todo.id))
            .join(RepertoireItem, RepertoireItem.project_id == Project.id)
            .join(PracticeLog, PracticeLog.repertoire_id == RepertoireItem.id)
            .outerjoin(Todo, Todo.practice_log_id == PracticeLog.id)
            .where(Project.group_id.in_(joined), PracticeLog.author_id == user_id)
            .group_by(Project.group_id)
        ):
            log_counts[group_id] = logs
            task_counts[group_id] = tasks
    result = [
        DeletionGroup(
            group_id=group_id,
            name=name,
            owned=role == "owner",
            members=len(member_ids.get(group_id, [])),
            projects=len(project_ids.get(group_id, [])),
            scores=len(score_ids.get(group_id, [])),
            private_annotations=notes.get((group_id, "private"), 0),
            shared_annotations=notes.get((group_id, "project"), 0),
            practice_logs=log_counts.get(group_id, 0),
            detached_todos=task_counts.get(group_id, 0),
        )
        for group_id, name, role in visible
    ]
    scope = _review_digest(
        json.dumps([[g.model_dump() for g in result], member_ids, project_ids, score_ids], sort_keys=True)
    )
    return result, scope


def _reserve_deletion_write(db: DbSession, account: User) -> None:
    # SQLite ignores FOR UPDATE. Reserve the writer before trusting a receipt or
    # its state, then discard any account fields read before the reservation.
    if db.get_bind().dialect.name == "sqlite":
        db.execute(update(User).where(User.id == account.id).values(updated_at=User.updated_at))
        db.refresh(account)


@users_router.post("/me/deletion-review", response_model=DeletionReview)
def review_deletion(
    db: DbSession, settings: AppSettings, user: CurrentUser, response: Response
) -> DeletionReview:
    _require_local_account_authentication(settings)
    response.headers["Cache-Control"] = "no-store"
    account = db.scalar(
        select(User).where(User.id == user.id).with_for_update().execution_options(populate_existing=True)
    )
    if account is not None:
        _reserve_deletion_write(db, account)
    if account is None or not account.is_active:
        raise HTTPException(status_code=401, detail="session expired")
    groups, scope = _deletion_scope(db, account.id)
    receipt = secrets.token_hex(32)
    account.deletion_review_hash = _review_digest(receipt)
    account.deletion_scope = scope
    db.commit()
    return DeletionReview(review_id=receipt, groups=groups)


@users_router.post("/deletion-resolution", response_model=DeletionResolution)
def resolve_deletion(
    body: DeletionResolutionIn, db: DbSession, settings: AppSettings, response: Response
) -> DeletionResolution:
    # A committed deletion invalidates every bearer. This opaque receipt can only
    # report its outcome or cancel its pending review; it can never delete a user.
    _require_local_account_authentication(settings)
    response.headers["Cache-Control"] = "no-store"
    digest = _review_digest(body.review_id)
    account = db.scalar(select(User).where(User.deletion_review_hash == digest).with_for_update())
    if account is not None:
        _reserve_deletion_write(db, account)
    if account is None or account.deletion_review_hash != digest:
        return DeletionResolution(state="unknown")
    if account.deletion_scope == "deleted":
        return DeletionResolution(state="deleted")
    account.deletion_scope = "cancelled"
    db.commit()
    return DeletionResolution(state="cancelled")


@users_router.delete("/me", status_code=status.HTTP_204_NO_CONTENT)
def delete_me(
    body: UserDeleteIn,
    request: Request,
    db: DbSession,
    settings: AppSettings,
    user: CurrentUser,
) -> Response:
    _require_local_account_authentication(settings)
    account = db.scalar(
        select(User).where(User.id == user.id).with_for_update().execution_options(populate_existing=True)
    )
    if account is None or not account.is_active:
        raise HTTPException(status_code=401, detail="inactive or missing user")
    if normalize_email(str(body.email)) != account.email:
        raise HTTPException(status_code=400, detail="confirmation email does not match current account")
    if account.password_hash is not None:
        if body.current_password is None or not verify_password(
            body.current_password,
            account.password_hash,
        ):
            raise HTTPException(status_code=400, detail="current password is required and must be correct")
    else:
        if account.google_subject is None:
            raise HTTPException(status_code=400, detail="account cannot be reauthenticated")
        if body.google_id_token is not None:
            if not settings.google_client_id:
                raise HTTPException(status_code=503, detail="Google OAuth is not configured")
            verifier: GoogleTokenVerifier = request.app.state.google_verifier
            identity = verifier.verify(body.google_id_token, settings.google_client_id)
            if (
                not identity.email_verified
                or identity.subject != account.google_subject
                or normalize_email(identity.email) != account.email
            ):
                raise HTTPException(status_code=400, detail="Google reauthentication does not match account")
        elif body.account_delete_token is not None:
            try:
                token_user_id, token_email, token_google_subject, token_generation = (
                    decode_account_delete_token(settings, body.account_delete_token)
                )
            except TokenError as exc:
                raise HTTPException(
                    status_code=400,
                    detail="invalid or expired account deletion token",
                ) from exc
            if (
                token_user_id != account.id
                or token_email != account.email
                or token_google_subject != account.google_subject
                or token_generation != account.auth_generation
            ):
                raise HTTPException(status_code=400, detail="invalid or expired account deletion token")
        else:
            raise HTTPException(status_code=400, detail="account reauthentication is required")

    # Avoid holding SQLite's writer while waiting on password / Google verification.
    # The proof is invalid if the account changed while that work was in progress.
    verified = (account.auth_generation, account.email, account.password_hash, account.google_subject)
    _reserve_deletion_write(db, account)
    if not account.is_active or verified != (
        account.auth_generation,
        account.email,
        account.password_hash,
        account.google_subject,
    ):
        raise HTTPException(status_code=401, detail="account changed during verification")

    owned_groups, owned_scores = _lock_owned_groups_and_scores(db, account.id)
    if body.review_id is not None:
        _, scope = _deletion_scope(db, account.id, lock=True)
        if account.deletion_review_hash != _review_digest(body.review_id) or account.deletion_scope != scope:
            raise HTTPException(
                status_code=409, detail="deletion review changed; check affected groups again"
            )
        account.deletion_scope = "deleted"
    else:
        # Legacy clients did not create a receipt. Do not confirm an unrelated review.
        account.deletion_review_hash = None
        account.deletion_scope = None
    enqueue_score_cleanup(
        db,
        owned_scores,
        settings,
        reason="account",
    )

    for group in owned_groups:
        db.delete(group)
    db.execute(delete(GroupMember).where(GroupMember.user_id == account.id))
    # Only private notes belong to the departing user. Shared directions
    # keep the anonymized author, like other contributions to surviving groups.
    db.execute(delete(Annotation).where(Annotation.author_id == account.id, Annotation.scope != "project"))
    # Lock parents before detaching tasks so concurrent FK inserts cannot slip
    # between the update and the cascading delete on PostgreSQL.
    log_ids = select(PracticeLog.id).where(PracticeLog.author_id == account.id)
    db.execute(log_ids.order_by(PracticeLog.id).with_for_update()).all()
    db.execute(update(Todo).where(Todo.practice_log_id.in_(log_ids)).values(practice_log_id=None))
    db.execute(delete(PracticeLog).where(PracticeLog.author_id == account.id))
    db.execute(delete(DeviceCalibration).where(DeviceCalibration.user_id == account.id))
    db.execute(delete(RefreshSession).where(RefreshSession.user_id == account.id))
    db.execute(update(Todo).where(Todo.assignee_id == account.id).values(assignee_id=None))

    account.email = f"deleted-{account.id}@deleted.invalid"
    account.display_name = "Deleted user"
    account.password_hash = None
    account.google_subject = None
    account.email_verified_at = None
    account.email_verification_sent_at = None
    account.password_reset_sent_at = None
    account.account_delete_sent_at = None
    account.auth_generation += 1
    account.is_active = False
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
