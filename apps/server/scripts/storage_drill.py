"""Disposable loopback API and S3 protocol fixture for the dedicated browser drill only."""

import os
import secrets
import signal
from collections import Counter
from contextlib import chdir
from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from types import FrameType
from typing import Any, Literal
from urllib.parse import unquote

import uvicorn
from fastapi import FastAPI, HTTPException, Request, Response
from sqlalchemy import select
from starlette.datastructures import UploadFile
from starlette.middleware.trustedhost import TrustedHostMiddleware

from app.models import Group, GroupMember, Project, RepertoireItem, Score, StorageDeletionJob, User, utcnow
from app.security import create_token_pair
from app.serializers import user_out
from app.storage_lifecycle import StorageLifecycleWorker

PORT = 46171
BUCKET = "drill-scores"
BASE = f"http://127.0.0.1:{PORT}"


def _control(request: Request) -> None:
    if request.headers.get("x-fmr-drill") != "local-test" or "origin" in request.headers:
        raise HTTPException(403)


def _fixture(app: FastAPI, web_origin: str) -> None:
    """The fixture checks browser/form transport and S3 operations, not AWS authorization."""
    objects: dict[str, bytes] = {}
    events: Counter[str] = Counter()
    failure = "none"
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1"])

    @app.post("/_drill/start/{scenario}")
    def start(request: Request, scenario: Literal["none", "copy", "download"]) -> dict[str, Any]:
        nonlocal failure
        _control(request)
        with app.state.database.session_factory() as db:
            if (
                objects
                or db.scalar(select(Score.id))
                or db.scalar(select(StorageDeletionJob.id).where(StorageDeletionJob.status != "completed"))
            ):
                raise HTTPException(409, "previous exercise did not clean up")
            events.clear()
            failure = scenario
            user = db.get(User, "owner")
            if user is None:
                user = User(
                    id="owner",
                    email="drill@example.com",
                    display_name="Storage drill",
                    email_verified_at=utcnow(),
                )
                db.add_all([user, Group(id="group", name="Storage drill")])
                db.flush()
                db.add_all(
                    [
                        Project(id="project", group_id="group", name="Rehearsal"),
                        GroupMember(group_id="group", user_id=user.id, role="owner"),
                    ]
                )
                db.flush()
                db.add(RepertoireItem(id="piece", project_id="project", title="Rehearsal"))
                db.commit()
            access, refresh, seconds = create_token_pair(db, app.state.settings, user)
            return {
                "user": user_out(user).model_dump(mode="json", by_alias=True),
                "tokens": {
                    "accessToken": access,
                    "refreshToken": refresh,
                    "expiresIn": seconds,
                    "tokenType": "bearer",
                },
            }

    @app.post("/_drill/status")
    def status(request: Request, cleanup: bool = False) -> dict[str, Any]:
        _control(request)
        if cleanup:
            # Let signed URLs and late-write protection expire only on the fixture's worker clock.
            worker = StorageLifecycleWorker(
                app.state.database,
                app.state.storage,
                app.state.settings,
                clock=lambda: utcnow() + timedelta(days=3),
            )
            worker.run_once()
        with app.state.database.session_factory() as db:
            scores = list(db.scalars(select(Score)))
            jobs = list(
                db.scalars(select(StorageDeletionJob).where(StorageDeletionJob.status != "completed"))
            )
            return {
                "ready": [s.id for s in scores if s.upload_status == "ready"],
                "pending": sum(s.upload_status == "pending" for s in scores),
                "unfinished": len(jobs),
                "objects": len(objects),
                "events": events,
            }

    def direct_browser(request: Request) -> None:
        if request.headers.get("origin") != web_origin or "authorization" in request.headers:
            raise HTTPException(403, "browser origin or credential isolation failed")

    @app.post(f"/{BUCKET}")
    async def upload(request: Request) -> Response:
        direct_browser(request)
        async with request.form(max_files=1, max_fields=20) as form:
            file, key = form.get("file"), form.get("key")
            if (
                not isinstance(file, UploadFile)
                or not isinstance(key, str)
                or not key.startswith("staging/scores/")
                or not form.get("policy")
                or not (form.get("x-amz-signature") or form.get("signature"))
                or form.get("Content-Type") != file.content_type
            ):
                raise HTTPException(400, "bad presigned multipart form")
            data = await file.read(65537)
            if not data or len(data) > 65536:
                raise HTTPException(413)
            objects[key] = data
            events["browserPost"] += 1
        return Response(status_code=204)

    @app.head(f"/{BUCKET}/{{key:path}}")
    def head(key: str) -> Response:
        if key not in objects:
            return Response(status_code=404)
        return Response(headers={"Content-Length": str(len(objects[key]))})

    @app.put(f"/{BUCKET}/{{key:path}}")
    def copy(key: str, request: Request) -> Response:
        source = unquote(request.headers.get("x-amz-copy-source", "")).lstrip("/")
        if not key.startswith("scores/") or not source.startswith(BUCKET + "/staging/scores/"):
            raise HTTPException(400)
        source = source.removeprefix(BUCKET + "/")
        if source not in objects:
            raise HTTPException(404)
        events["copy"] += 1
        if failure == "copy":
            return Response("<Error><Code>AccessDenied</Code></Error>", status_code=403)
        objects[key] = objects[source]
        return Response(
            "<CopyObjectResult><ETag>fixture</ETag></CopyObjectResult>", media_type="application/xml"
        )

    @app.get(f"/{BUCKET}/{{key:path}}")
    def download(key: str, request: Request) -> Response:
        direct_browser(request)
        if key not in objects or not key.startswith("scores/"):
            raise HTTPException(404)
        if not (request.query_params.get("X-Amz-Signature") or request.query_params.get("Signature")):
            raise HTTPException(403)
        events["browserGet"] += 1
        if failure == "download":
            raise HTTPException(503, "Drill download unavailable")
        return Response(objects[key], media_type="image/png", headers={"Cache-Control": "no-store"})

    @app.delete(f"/{BUCKET}/{{key:path}}")
    def delete(key: str) -> Response:
        objects.pop(key, None)
        events["delete"] += 1
        return Response(status_code=204)


def _shutdown(_signal: int, _frame: FrameType | None) -> None:
    # Uvicorn re-raises SIGTERM after graceful shutdown. Unwind the tempdir too.
    raise SystemExit(0)


def main() -> None:
    if os.getenv("PORTFOLIO_BRANCH") != "dev" or os.getenv("PORTFOLIO_AUTH_MODE") != "local":
        raise SystemExit("This drill is restricted to dev/local.")
    web_port = int(os.environ.get("DRILL_WEB_PORT", "4173"))
    if not 1024 <= web_port <= 65535 or web_port == PORT:
        raise SystemExit("Expected a different loopback preview port.")
    web_origin = f"http://127.0.0.1:{web_port}"
    # Do not import the API (or read its dotenv) until the process is fully isolated.
    signal.signal(signal.SIGTERM, _shutdown)
    with TemporaryDirectory(prefix="fmr-storage-drill-") as root, chdir(root):
        for key in list(os.environ):
            if key.startswith(("AWS_", "FMR_", "BOTO_")) or key.lower().endswith("_proxy"):
                del os.environ[key]
        os.environ.update(
            AWS_EC2_METADATA_DISABLED="true",
            AWS_CONFIG_FILE=os.devnull,
            AWS_SHARED_CREDENTIALS_FILE=os.devnull,
            BOTO_CONFIG=os.devnull,
            AWS_ACCESS_KEY_ID=secrets.token_hex(12),
            AWS_SECRET_ACCESS_KEY=secrets.token_hex(24),
            NO_PROXY="127.0.0.1",
            FMR_ENVIRONMENT="test",
        )
        from app.config import Settings
        from app.main import create_app

        settings = Settings(
            environment="test",
            portfolio_branch="dev",
            portfolio_auth_mode="local",
            jwt_secret=secrets.token_urlsafe(32),
            database_url=f"sqlite:///{Path(root) / 'drill.db'}",
            local_uploads_dir=Path(root) / "objects",
            storage_backend="s3",
            s3_region="us-east-1",
            s3_bucket=BUCKET,
            s3_endpoint_url=BASE,
            storage_worker_enabled=False,
            cors_origins=[web_origin],
            max_upload_bytes=65536,
        )
        app = create_app(settings)
        _fixture(app, web_origin)
        uvicorn.run(app, host="127.0.0.1", port=PORT, access_log=False, log_level="error")


if __name__ == "__main__":
    main()
