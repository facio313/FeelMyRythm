"""Split shared keys only on an offline, local PostgreSQL restore and its uploads copy."""

from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import tempfile
from pathlib import Path

import sqlalchemy as sa

from app.config import load_settings
from app.legacy_import import validate_legacy_layout, validate_legacy_values


def _digest(path: Path) -> bytes:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").digest()


def _file(root: Path, key: str) -> Path:
    current = root
    for part in key.split("/"):
        if part in ("", ".", "..") or "\\" in part:
            raise ValueError("Expected relative storage key")
        current /= part
        if current.is_symlink():
            raise ValueError("Unexpected link in the upload copy")
    if root not in current.resolve(strict=True).parents or not current.is_file():
        raise ValueError("Missing source in the upload copy")
    return current


def _publish_copy(root: Path, source: Path, key: str) -> None:
    target = root / key
    digest = _digest(source)
    if target.is_symlink():
        raise ValueError("Unexpected link in the upload copy")
    if not target.exists():
        with tempfile.NamedTemporaryFile(dir=root) as temp:
            with source.open("rb") as original:
                shutil.copyfileobj(original, temp)
            temp.flush()
            os.fsync(temp.fileno())
            if _digest(Path(temp.name)) != digest:
                raise RuntimeError("Copy verification failed")
            # Publish without replacing another file, even after a concurrent restore.
            os.link(temp.name, target)
    if not target.is_file() or source.samefile(target) or _digest(target) != digest:
        raise RuntimeError("Destination conflict. No shared references changed.")


def prepare(connection: sa.Connection, uploads: Path, *, apply: bool = False) -> int:
    """Call inside one transaction. An interrupted run can reuse only verified copies."""
    root = uploads.resolve(strict=True)
    if not root.is_dir():
        raise ValueError("Missing offline uploads directory")
    validate_legacy_layout(connection)
    if apply:
        connection.execute(sa.text("LOCK TABLE scores IN SHARE ROW EXCLUSIVE MODE NOWAIT"))
    records = connection.execute(sa.text("SELECT id, stored_name FROM scores ORDER BY stored_name,id")).all()
    originals = {key for _, key in records}
    assigned: set[str] = set()
    count = 0
    for score_id, key in records:
        source = _file(root, key)
        if key not in assigned:
            assigned.add(key)
            continue
        count += 1
        new_key = "legacy-" + hashlib.sha256(score_id.encode()).hexdigest()[:40]
        if new_key in originals or new_key in assigned:
            raise RuntimeError("Planned key collides with an existing reference")
        if apply:
            _publish_copy(root, source, new_key)
            connection.execute(
                sa.text("UPDATE scores SET stored_name=:key WHERE id=:id AND stored_name=:previous"),
                {"id": score_id, "key": new_key, "previous": key},
            )
        assigned.add(new_key)
    if apply:
        validate_legacy_values(connection)
    return count


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--uploads-copy", type=Path, required=True)
    parser.add_argument("--apply-offline-copy", action="store_true")
    args = parser.parse_args()
    settings = load_settings()
    url = sa.engine.make_url(settings.database_url)
    host = url.query.get("host", url.host) or ""
    if (
        settings.environment == "production"
        or settings.portfolio_auth_mode != "local"
        or settings.storage_backend != "local"
        or url.get_backend_name() != "postgresql"
        or not isinstance(host, str)
        or (host not in {"localhost", "127.0.0.1", "::1", ""} and not host.startswith("/"))
    ):
        parser.error("Use a dev/local PostgreSQL restore and an isolated copy of the uploads")
    engine = sa.create_engine(url)
    try:
        with engine.begin() as connection:
            count = prepare(connection, args.uploads_copy, apply=args.apply_offline_copy)
        print(f"References {'separated' if args.apply_offline_copy else 'requiring separation'}: {count}")
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
