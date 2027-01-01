from __future__ import annotations

import uuid
from datetime import UTC, date, datetime
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    event,
    true,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.orm.base import LoaderCallableStatus

from .db import Base


def new_id() -> str:
    return str(uuid.uuid4())


def utcnow() -> datetime:
    return datetime.now(UTC)


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class User(TimestampMixin, Base):
    __tablename__ = "users"
    __table_args__ = (Index("uq_users_deletion_review_hash", "deletion_review_hash", unique=True),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    email: Mapped[str] = mapped_column(String(320), unique=True, index=True)
    display_name: Mapped[str] = mapped_column(String(120))
    password_hash: Mapped[str | None] = mapped_column(String(255))
    google_subject: Mapped[str | None] = mapped_column(String(255), unique=True)
    # Set only by the trusted SSO exchange. Once non-null, this stable central
    # subject is never reassigned, even when the central email address changes.
    sso_subject: Mapped[str | None] = mapped_column(String(255), unique=True, index=True)
    email_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    email_verification_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    password_reset_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deletion_review_hash: Mapped[str | None] = mapped_column(String(64))
    deletion_scope: Mapped[str | None] = mapped_column(String(64))
    account_delete_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    auth_generation: Mapped[int] = mapped_column(Integer, default=0)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)


@event.listens_for(User.sso_subject, "set", retval=True, active_history=True)
def _keep_sso_subject_immutable(
    _target: User,
    value: str | None,
    previous: object,
    _initiator: object,
) -> str | None:
    if previous not in (None, LoaderCallableStatus.NO_VALUE) and value != previous:
        raise ValueError("sso_subject is immutable once linked")
    return value


class RefreshSession(Base):
    __tablename__ = "refresh_sessions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[bytes] = mapped_column(LargeBinary(32), unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Group(TimestampMixin, Base):
    __tablename__ = "groups"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(160))
    description: Mapped[str] = mapped_column(Text, default="")
    members: Mapped[list[GroupMember]] = relationship(back_populates="group", cascade="all, delete-orphan")


class GroupMember(Base):
    __tablename__ = "group_members"
    __table_args__ = (UniqueConstraint("group_id", "user_id", name="uq_group_member"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    group_id: Mapped[str] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(16))
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    group: Mapped[Group] = relationship(back_populates="members")
    user: Mapped[User] = relationship()


class Project(TimestampMixin, Base):
    __tablename__ = "projects"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    group_id: Mapped[str] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(180))
    description: Mapped[str] = mapped_column(Text, default="")


class RepertoireItem(TimestampMixin, Base):
    __tablename__ = "repertoire_items"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(255))
    composer: Mapped[str] = mapped_column(String(180), default="")
    notes: Mapped[str] = mapped_column(Text, default="")


class TempoMapRevision(Base):
    __tablename__ = "tempo_map_revisions"
    __table_args__ = (
        UniqueConstraint("repertoire_id", "revision", name="uq_tempo_map_revision"),
        Index("ix_tempo_map_latest", "repertoire_id", "revision"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    repertoire_id: Mapped[str] = mapped_column(
        ForeignKey("repertoire_items.id", ondelete="CASCADE"), index=True
    )
    revision: Mapped[int] = mapped_column(Integer)
    data: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_by_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Score(TimestampMixin, Base):
    __tablename__ = "scores"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    repertoire_id: Mapped[str] = mapped_column(
        ForeignKey("repertoire_items.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str] = mapped_column(String(16))
    instrument: Mapped[str] = mapped_column(String(120), default="")
    filename: Mapped[str] = mapped_column(String(255))
    content_type: Mapped[str] = mapped_column(String(128))
    storage_key: Mapped[str] = mapped_column(String(512), unique=True)
    staging_key: Mapped[str | None] = mapped_column(String(512), unique=True, index=True)
    upload_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    size_bytes: Mapped[int | None] = mapped_column(Integer)
    upload_status: Mapped[str] = mapped_column(String(16), default="pending")
    created_by_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))


class StorageDeletionJob(TimestampMixin, Base):
    __tablename__ = "storage_deletion_jobs"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'leased', 'completed')",
            name="ck_storage_deletion_jobs_status",
        ),
        Index(
            "ix_storage_deletion_jobs_due",
            "status",
            "next_attempt_at",
            "lease_expires_at",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    storage_key: Mapped[str] = mapped_column(String(512), unique=True)
    reason: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(16), default="pending")
    attempt_count: Mapped[int] = mapped_column(Integer, default=0)
    next_attempt_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    lease_owner: Mapped[str | None] = mapped_column(String(36))
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error: Mapped[str | None] = mapped_column(String(160))
    guard_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class MeasureMap(TimestampMixin, Base):
    __tablename__ = "measure_maps"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    score_id: Mapped[str] = mapped_column(
        ForeignKey("scores.id", ondelete="CASCADE"), unique=True, index=True
    )
    revision: Mapped[int] = mapped_column(Integer, default=1)
    regions: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    measure_number_offset: Mapped[int] = mapped_column(Integer, default=0)
    updated_by_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))


class OmrDraftJob(TimestampMixin, Base):
    __tablename__ = "omr_draft_jobs"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'running', 'succeeded', 'failed')",
            name="ck_omr_draft_jobs_status",
        ),
        Index("ix_omr_draft_jobs_score_created", "score_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    score_id: Mapped[str] = mapped_column(ForeignKey("scores.id", ondelete="CASCADE"), index=True)
    requested_by_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    expected_measure_map_revision: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(16), default="pending")
    regions: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    warnings: Mapped[list[str]] = mapped_column(JSON, default=list)
    additional_movement_files: Mapped[bytes | None] = mapped_column(LargeBinary, deferred=True)
    error: Mapped[str | None] = mapped_column(String(500))


class ScoreAccompaniment(Base):
    """One review candidate and one approved result per immutable score source."""

    __tablename__ = "score_accompaniments"

    score_id: Mapped[str] = mapped_column(ForeignKey("scores.id", ondelete="CASCADE"), primary_key=True)
    draft_job_id: Mapped[str | None] = mapped_column(String(36))
    draft_xml: Mapped[bytes | None] = mapped_column(LargeBinary, deferred=True)
    approved_job_id: Mapped[str | None] = mapped_column(String(36))
    approved_xml: Mapped[bytes | None] = mapped_column(LargeBinary, deferred=True)


class Annotation(TimestampMixin, Base):
    __tablename__ = "annotations"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    score_id: Mapped[str] = mapped_column(ForeignKey("scores.id", ondelete="CASCADE"), index=True)
    author_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    scope: Mapped[str] = mapped_column(String(16))
    revision: Mapped[int] = mapped_column(Integer, default=1)
    data: Mapped[dict[str, Any]] = mapped_column(JSON)


class PracticeLog(TimestampMixin, Base):
    __tablename__ = "practice_logs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    repertoire_id: Mapped[str] = mapped_column(
        ForeignKey("repertoire_items.id", ondelete="CASCADE"), index=True
    )
    author_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    content: Mapped[str] = mapped_column(Text)
    anchors: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)


class Todo(TimestampMixin, Base):
    __tablename__ = "todos"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    repertoire_id: Mapped[str] = mapped_column(
        ForeignKey("repertoire_items.id", ondelete="CASCADE"), index=True
    )
    practice_log_id: Mapped[str | None] = mapped_column(
        ForeignKey("practice_logs.id", ondelete="CASCADE"), index=True
    )
    content: Mapped[str] = mapped_column(Text)
    legacy_assignee: Mapped[str | None] = mapped_column(String(64))
    assignee_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    due_date: Mapped[date | None] = mapped_column(Date)
    done: Mapped[bool] = mapped_column(Boolean, default=False)
    created_by_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))


class PracticeSession(TimestampMixin, Base):
    __tablename__ = "practice_sessions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    room_id: Mapped[str] = mapped_column(String(36), unique=True, index=True)
    repertoire_id: Mapped[str] = mapped_column(
        ForeignKey("repertoire_items.id", ondelete="CASCADE"), index=True
    )
    leader_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    tempo_map_revision: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(16), default="idle")
    anchor_measure: Mapped[int | None] = mapped_column(Integer)
    anchor_pass: Mapped[int | None] = mapped_column(Integer)
    transport_version: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    count_in: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    expected_end_ns: Mapped[int | None] = mapped_column(BigInteger)
    server_start_time_ns: Mapped[int | None] = mapped_column(BigInteger)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class DeviceCalibration(TimestampMixin, Base):
    __tablename__ = "device_calibrations"
    __table_args__ = (
        UniqueConstraint("user_id", "device_fingerprint", "output_label", name="uq_device_calibration"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    device_fingerprint: Mapped[str] = mapped_column(String(255))
    output_label: Mapped[str] = mapped_column(String(255))
    offset_ms: Mapped[float] = mapped_column(Float)


class PracticeAccompanimentSource(Base):
    __tablename__ = "practice_accompaniment_sources"
    __table_args__ = (UniqueConstraint("score_id", "job_id", name="uq_practice_source_score_job"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    score_id: Mapped[str] = mapped_column(ForeignKey("scores.id", ondelete="CASCADE"))
    job_id: Mapped[str] = mapped_column(String(36))
    music_xml: Mapped[bytes] = mapped_column(LargeBinary, deferred=True)


class SharedPracticeVersion(Base):
    __tablename__ = "shared_practice_versions"
    __table_args__ = (Index("ix_shared_practice_versions_score_created", "score_id", "created_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    score_id: Mapped[str] = mapped_column(ForeignKey("scores.id", ondelete="CASCADE"))
    kind: Mapped[str | None] = mapped_column(String(16))
    instrument: Mapped[str | None] = mapped_column(String(120))
    tags: Mapped[list[str]] = mapped_column(JSON, default=list, server_default="[]")
    tag_revision: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    name: Mapped[str] = mapped_column(String(120))
    tempo_map_revision: Mapped[int] = mapped_column(Integer)
    start_measure: Mapped[int] = mapped_column(Integer)
    with_count_in: Mapped[bool] = mapped_column(Boolean)
    concert_a_hz: Mapped[int] = mapped_column(Integer, default=440, server_default="440")
    practice_speed_percent: Mapped[int] = mapped_column(Integer, default=100, server_default="100")
    practice_loop: Mapped[dict[str, int] | None] = mapped_column(JSON(none_as_null=True))
    with_beat_clicks: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    selected_part_ids: Mapped[list[str]] = mapped_column(JSON)
    selected_part_names: Mapped[dict[str, str]] = mapped_column(JSON, default=dict, server_default="{}")
    measure_map: Mapped[dict[str, Any] | None] = mapped_column(JSON, deferred=True)
    approved_job_id: Mapped[str | None] = mapped_column(String(36))
    source_id: Mapped[str | None] = mapped_column(
        ForeignKey("practice_accompaniment_sources.id", ondelete="SET NULL"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
