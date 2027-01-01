from __future__ import annotations

from dataclasses import asdict
from datetime import UTC, timedelta

from fastapi import APIRouter
from sqlalchemy import and_, func, or_, select

from ..auth_cleanup import cleanup_legacy_auth, inventory_legacy_auth
from ..dependencies import CurrentUser, DbSession, SsoAdmin
from ..models import RefreshSession, StorageDeletionJob, utcnow
from ..schemas import AuthCleanupIn, AuthCleanupOut, AuthInventoryOut, StorageInventoryOut

router = APIRouter(prefix="/api", tags=["operations"])


@router.get("/operations/auth-inventory", response_model=AuthInventoryOut)
def auth_inventory(
    db: DbSession,
    _user: CurrentUser,
    _identity: SsoAdmin,
) -> AuthInventoryOut:
    return AuthInventoryOut.model_validate(asdict(inventory_legacy_auth(db)))


@router.get("/operations/storage-inventory", response_model=StorageInventoryOut)
def storage_inventory(
    db: DbSession,
    _user: CurrentUser,
    _identity: SsoAdmin,
) -> StorageInventoryOut:
    job = StorageDeletionJob
    now = utcnow()
    pending = job.status != "completed"
    staging = job.storage_key.startswith("staging/")
    guarded = and_(job.guard_until > now, job.last_error.is_(None))
    expired = and_(job.status == "leased", job.lease_expires_at <= now)
    # Overdue is about missed due dates, not time spent waiting for an S3
    # signature to expire. Failed guarded requests are real retries.
    delayed = and_(job.status == "pending", job.next_attempt_at < now - timedelta(hours=1))
    row = db.execute(
        select(
            func.count().filter(pending).label("outstanding"),
            func.count().filter(pending, ~staging).label("originals"),
            func.count().filter(pending, staging).label("staging"),
            func.count().filter(pending, guarded).label("guarded"),
            func.count().filter(pending, job.last_error.is_not(None)).label("retries"),
            func.count().filter(expired).label("expired"),
            func.count().filter(or_(delayed, expired)).label("overdue"),
            func.min(job.created_at).filter(pending).label("oldest"),
            func.max(job.completed_at).filter(job.status == "completed").label("latest"),
        )
    ).one()
    oldest = row.oldest.replace(tzinfo=UTC) if row.oldest and not row.oldest.tzinfo else row.oldest
    latest = row.latest.replace(tzinfo=UTC) if row.latest and not row.latest.tzinfo else row.latest
    return StorageInventoryOut(
        outstanding=row.outstanding,
        pending_originals=row.originals,
        pending_staging=row.staging,
        guarded_rechecks=row.guarded,
        retrying=row.retries,
        expired_leases=row.expired,
        overdue=row.overdue,
        oldest_outstanding_seconds=max(0, int((now - oldest).total_seconds())) if oldest else None,
        last_completed_at=latest,
    )


@router.post("/admin/auth-cleanup", response_model=AuthCleanupOut)
def auth_cleanup(
    body: AuthCleanupIn,
    db: DbSession,
    _user: CurrentUser,
    _identity: SsoAdmin,
) -> AuthCleanupOut:
    result = cleanup_legacy_auth(
        db,
        purge_active_refresh_sessions=body.confirm_purge_active_refresh_sessions,
    )
    return AuthCleanupOut(
        inventory_before=AuthInventoryOut.model_validate(asdict(result.inventory_before)),
        users_cleaned=result.users_cleaned,
        refresh_sessions_deleted=result.refresh_sessions_deleted,
        stale_refresh_sessions_deleted=result.stale_refresh_sessions_deleted,
        active_refresh_sessions_deleted=result.active_refresh_sessions_deleted,
        total_refresh_sessions_deleted=(
            result.refresh_sessions_deleted
            + result.stale_refresh_sessions_deleted
            + result.active_refresh_sessions_deleted
        ),
        remaining_refresh_sessions=db.scalar(select(func.count()).select_from(RefreshSession)) or 0,
    )
