from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from threading import BoundedSemaphore
from typing import Any

from anyio import CapacityLimiter
from fastapi import FastAPI, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.openapi.utils import get_openapi
from pydantic import TypeAdapter
from sqlalchemy import text

from . import annotation_ws, ws
from .annotation_sync import AnnotationSyncHub
from .auth_cleanup import cleanup_legacy_auth
from .config import Settings, load_settings
from .db import Database
from .mailer import MailDeliveryManager, MailSender, make_mail_sender
from .omr import OmrDraftManager, OmrProcessor
from .rooms import RoomManager
from .routers import (
    auth,
    calibrations,
    group_library,
    groups,
    operations,
    practice_versions,
    repertoire,
    rooms,
    scores,
)
from .schemas import (
    AnnotationWsClientMessage,
    AnnotationWsServerMessage,
    ServerEnvelope,
    WsClientMessage,
    WsServerMessage,
)
from .security import GoogleAuthVerifier, GoogleTokenVerifier, PasswordVerifier
from .storage import LocalObjectStorage, make_storage
from .storage_capacity import LOCAL_PROMOTION_LIMIT, LOCAL_TRANSFER_LIMIT, local_capacity
from .storage_lifecycle import StorageLifecycleWorker

LOGGER = logging.getLogger(__name__)


def _install_protocol_schemas(app: FastAPI) -> None:
    def custom_openapi() -> dict[str, Any]:
        if app.openapi_schema is not None:
            return app.openapi_schema
        schema = get_openapi(
            title=app.title,
            version=app.version,
            description=app.description,
            routes=app.routes,
        )
        components = schema.setdefault("components", {}).setdefault("schemas", {})
        for name, adapter in {
            "WsClientMessage": TypeAdapter(WsClientMessage),
            "WsServerMessage": TypeAdapter(WsServerMessage),
            "AnnotationWsClientMessage": TypeAdapter(AnnotationWsClientMessage),
            "AnnotationWsServerMessage": TypeAdapter(AnnotationWsServerMessage),
            "ServerEnvelope": TypeAdapter(ServerEnvelope),
        }.items():
            generated = adapter.json_schema(ref_template="#/components/schemas/{model}")
            definitions = generated.pop("$defs", {})
            components.update(definitions)
            components[name] = generated
        app.openapi_schema = schema
        return schema

    app.openapi = custom_openapi  # type: ignore[method-assign]


def create_app(
    settings: Settings | None = None,
    *,
    google_verifier: GoogleTokenVerifier | None = None,
    mail_sender: MailSender | None = None,
    omr_processor: OmrProcessor | None = None,
) -> FastAPI:
    resolved = settings or load_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        database = Database(resolved.database_url)
        if resolved.auto_create_schema:
            database.create_schema()
        if resolved.sso_enabled:
            with database.session_factory() as db:
                cleanup_result = cleanup_legacy_auth(db)
            LOGGER.info(
                "SSO auth cleanup users=%d legacy_refresh_sessions=%d stale_refresh_sessions=%d",
                cleanup_result.users_cleaned,
                cleanup_result.refresh_sessions_deleted,
                cleanup_result.stale_refresh_sessions_deleted,
            )
        sender = mail_sender or make_mail_sender(resolved)
        mail_delivery_manager = MailDeliveryManager(
            sender,
            worker_count=resolved.mail_worker_count,
            queue_capacity=resolved.mail_queue_capacity,
        )
        storage = make_storage(resolved)
        storage_lifecycle = StorageLifecycleWorker(database, storage, resolved)
        omr_drafts = OmrDraftManager(database, storage, resolved, omr_processor)
        app.state.settings = resolved
        app.state.database = database
        app.state.storage = storage
        # Leave the default worker pool available for unrelated requests and realtime services.
        app.state.score_upload_workers = CapacityLimiter(LOCAL_TRANSFER_LIMIT)
        app.state.local_transfers = CapacityLimiter(LOCAL_TRANSFER_LIMIT)
        app.state.local_promotions = BoundedSemaphore(LOCAL_PROMOTION_LIMIT)
        app.state.musicxml_workers = CapacityLimiter(2)
        app.state.storage_lifecycle = storage_lifecycle
        app.state.omr_drafts = omr_drafts
        app.state.google_verifier = google_verifier or GoogleAuthVerifier()
        app.state.password_verifier = PasswordVerifier(resolved.password_verify_concurrency)
        app.state.mail_sender = sender
        app.state.mail_delivery_manager = mail_delivery_manager
        app.state.rooms = RoomManager(database, resolved)
        app.state.annotation_sync = AnnotationSyncHub(database)
        rooms_started = False
        mail_delivery_manager.start()
        try:
            storage_lifecycle.start()
            omr_drafts.start()
            app.state.annotation_sync.start()
            rooms_started = True
            await app.state.rooms.start()
            yield
        finally:
            await app.state.annotation_sync.stop()
            if rooms_started:
                await app.state.rooms.stop()
            await omr_drafts.stop()
            await storage_lifecycle.stop()
            await asyncio.to_thread(
                mail_delivery_manager.close,
                resolved.mail_shutdown_timeout_seconds,
            )
            database.dispose()

    application = FastAPI(
        title="FeelMyRythm API",
        version="0.1.0",
        description=(
            "REST API and WebSocket clock/transport gateway. Clients expand tempo-map beats locally; "
            "the server only agrees on revision, anchor, and absolute server time."
        ),
        lifespan=lifespan,
    )
    application.add_middleware(
        CORSMiddleware,
        allow_origins=resolved.cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
        expose_headers=["Retry-After"],
    )
    for router in (
        auth.router,
        auth.users_router,
        operations.router,
        groups.router,
        group_library.router,
        repertoire.router,
        scores.router,
        practice_versions.router,
        calibrations.router,
        rooms.router,
        ws.router,
        annotation_ws.router,
    ):
        application.include_router(router)

    revision_file = Path("/etc/fmr-source-revision")
    revision = revision_file.read_text(encoding="ascii") if revision_file.is_file() else None
    if revision is not None and not re.fullmatch("[0-9a-f]{40}", revision):
        raise RuntimeError("invalid server image revision")

    @application.get("/api/health", tags=["system"])
    def health(response: Response) -> dict[str, bool]:
        if revision:
            response.headers["X-FMR-Revision"] = revision
        with application.state.database.session_factory() as db:
            db.execute(text("SELECT 1"))
        application.state.rooms.check_health()
        if isinstance(application.state.storage, LocalObjectStorage):
            try:
                capacity = local_capacity(application.state.settings)
            except OSError as exc:
                raise HTTPException(status_code=503, detail="upload storage unavailable") from exc
            if not capacity.sufficient:
                raise HTTPException(status_code=503, detail="upload storage capacity low")
        return {"ok": True}

    _install_protocol_schemas(application)
    return application


app = create_app()
