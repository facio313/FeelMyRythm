"""Developer checkout only. Keep the server and Alembic on the same root SQLite path."""

from __future__ import annotations

import argparse
import os
import shutil
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy.engine import make_url

from alembic import command
from app import models  # noqa: F401 -- populate metadata for all local tables
from app.config import Settings, load_settings
from app.db import Base

SERVER = Path(__file__).resolve().parents[1]
DATA = Path("apps/server/.data")
LOCAL_SETTINGS = """FMR_ENVIRONMENT=development
FMR_DATABASE_URL=sqlite:///./apps/server/.data/local/dev.db
FMR_AUTO_CREATE_SCHEMA=false
FMR_STORAGE_BACKEND=local
FMR_LOCAL_UPLOADS_DIR=./apps/server/.data/local/uploads
FMR_WEB_APP_BASE_URL=http://localhost:5173/feelmyrythm
FMR_PUBLIC_API_BASE_URL=http://localhost:8000
FMR_OMR_ENABLED=false
"""

# Only allow additions that have an unambiguous nullable or historical default
# in the Alembic schema. Other changes require a separate conversion.
OPTIONAL_COLUMNS = {
    "shared_practice_versions": {"kind", "instrument", "concert_a_hz"},
    "practice_sessions": {"transport_version", "count_in", "expected_end_ns"},
    "users": {"deletion_review_hash", "deletion_scope"},
    "todos": {"legacy_assignee"},
    "omr_draft_jobs": {"additional_movement_files"},
}


class SetupError(Exception):
    """Actionable, credential-free diagnostic for the developer."""


def init_settings() -> None:
    try:
        with Path(".env").open("x", encoding="utf-8") as target:
            target.write(LOCAL_SETTINGS)
    except FileExistsError:
        print("Kept existing .env. Check local URLs, database and uploads before continuing.")
    else:
        print("Created a local-only .env. Next: corepack pnpm dev:db migrate")


def alembic_config() -> Config:
    config = Config(str(SERVER / "alembic.ini"))
    config.set_main_option("script_location", str(SERVER / "alembic").replace("%", "%%"))
    return config


def head() -> str:
    revision = ScriptDirectory.from_config(alembic_config()).get_current_head()
    if not revision:
        raise SetupError("Missing Alembic head.")
    return revision


def upgrade(path: Path) -> None:
    if "?" in str(path.resolve()):
        raise SetupError("Choose a SQLite directory without URL query delimiters.")
    path.parent.mkdir(parents=True, exist_ok=True)
    previous = os.environ.get("FMR_DATABASE_URL")
    try:
        # env.py builds the engine from load_settings(), not from alembic.ini.
        os.environ["FMR_DATABASE_URL"] = "sqlite:///" + str(path.resolve())
        command.upgrade(alembic_config(), "head")
    finally:
        if previous is None:
            del os.environ["FMR_DATABASE_URL"]
        else:
            os.environ["FMR_DATABASE_URL"] = previous
    if revision_at(path) != head():
        raise SetupError("The target file did not reach the expected revision.")


def revision_at(path: Path, *, allow_auto: bool = False) -> str | None:
    if not path.exists():
        return None
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
        if not tables:
            return None
        if "alembic_version" not in tables:
            if allow_auto and tables <= set(Base.metadata.tables):
                for table in Base.metadata.tables.values():
                    columns = {
                        row[0] for row in db.execute("SELECT name FROM pragma_table_info(?)", (table.name,))
                    }
                    if columns and not set(table.columns.keys()) <= columns:
                        break
                else:
                    return None
            raise SetupError(
                "Unversioned SQLite database. Stop the server and use "
                "corepack pnpm dev:db copy <database> <uploads> to create a new copy."
            )
        versions = db.execute("SELECT version_num FROM alembic_version").fetchall()
        if len(versions) != 1:
            raise SetupError("Expected a single Alembic revision. Inspect a backup before continuing.")
        return str(versions[0][0])


def prepare_database(settings: Settings, *, migrate: bool) -> None:
    url = make_url(settings.database_url)
    if url.get_backend_name() != "sqlite":
        if migrate:
            raise SetupError("dev:db migrate only supports local SQLite files.")
        return
    if not url.database or url.database == ":memory:" or url.query:
        if migrate or not settings.auto_create_schema:
            raise SetupError("Use a file-backed SQLite URL without query parameters.")
        return
    path = Path(url.database).resolve()
    print(f"SQLite: {path}", flush=True)
    current = revision_at(path, allow_auto=settings.auto_create_schema and not migrate)
    if settings.auto_create_schema:
        if migrate or current:
            raise SetupError("Set FMR_AUTO_CREATE_SCHEMA=false to use Alembic.")
        return
    if migrate:
        upgrade(path)
    elif current != head():
        raise SetupError("Missing or outdated schema. Run corepack pnpm dev:db migrate.")
    print(f"Alembic: {head()}")


def copy_rows(db: sqlite3.Connection) -> None:
    tables = {row[0] for row in db.execute("SELECT name FROM previous.sqlite_schema WHERE type='table'")}
    if "alembic_version" in tables:
        raise SetupError("This database already has Alembic history. Use dev:db migrate.")
    if tables != set(Base.metadata.tables):
        raise SetupError("Unsupported automatic schema. Table sets differ.")
    if db.execute("PRAGMA previous.integrity_check").fetchone() != ("ok",):
        raise SetupError("The source database failed its integrity check.")
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("BEGIN")
    db.execute("PRAGMA defer_foreign_keys=ON")
    for table in Base.metadata.tables.values():
        # Generate identifiers from the current application's metadata only.
        name = table.name
        original = {
            row[0]: (row[1].split("(")[0], row[2])
            for row in db.execute("SELECT name, type, pk FROM pragma_table_info(?, 'previous')", (name,))
        }
        expected = {
            row[0]: (row[1].split("(")[0], row[2])
            for row in db.execute("SELECT name, type, pk FROM pragma_table_info(?, 'main')", (name,))
        }
        missing = expected.keys() - original.keys()
        if not missing <= OPTIONAL_COLUMNS.get(name, set()) or any(
            expected.get(column) != definition for column, definition in original.items()
        ):
            raise SetupError(f"Unsupported automatic schema in {name}. Check column differences.")
        names = ", ".join(f'"{c.name}"' for c in table.columns if c.name in original)
        db.execute(f'INSERT INTO main."{name}" ({names}) SELECT {names} FROM previous."{name}"')
        if (
            db.execute(f'SELECT COUNT(*) FROM main."{name}"').fetchone()
            != db.execute(f'SELECT COUNT(*) FROM previous."{name}"').fetchone()
        ):
            raise SetupError(f"Row count mismatch in {name}.")
    if db.execute("PRAGMA main.foreign_key_check").fetchone():
        raise SetupError("Dangling references in SQLite copy.")
    db.commit()


def copy_database(source: Path, uploads: Path) -> Path:
    source = source.resolve(strict=True)
    uploads = uploads.resolve(strict=True)
    if not source.is_file() or not uploads.is_dir():
        raise SetupError("Supply an existing SQLite database and upload directory.")
    if source.is_relative_to(uploads) or DATA.resolve().is_relative_to(uploads):
        raise SetupError("Use a separate upload directory outside the database and copy destination.")
    if any(Path(str(source) + suffix).exists() for suffix in ("-wal", "-shm", "-journal")):
        raise SetupError("Stop the old server and close the database cleanly before copying.")
    if any(item.is_symlink() for item in uploads.rglob("*")):
        raise SetupError("Upload directories containing symbolic links require manual review.")
    DATA.mkdir(parents=True, exist_ok=True)
    destination = Path(tempfile.mkdtemp(prefix="copy-", dir=DATA)).relative_to(Path.cwd())
    try:
        path = destination / "dev.db"
        upgrade(path)
        with closing(sqlite3.connect(path.resolve().as_uri(), uri=True)) as db:
            db.execute("ATTACH DATABASE ? AS previous", (source.as_uri() + "?mode=ro&immutable=1",))
            copy_rows(db)
            target = destination / "uploads"
            shutil.copytree(uploads, target)
            for key, size in db.execute(
                "SELECT storage_key, size_bytes FROM scores WHERE upload_status='ready'"
            ):
                file = (target / key).resolve()
                if (
                    not file.is_relative_to(target.resolve())
                    or not file.is_file()
                    or (size is not None and file.stat().st_size != size)
                ):
                    raise SetupError("Missing or incomplete score in the copied uploads.")
    except Exception:
        # This call owns only the fresh private directory created by mkdtemp.
        shutil.rmtree(destination)
        raise
    return destination


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    for action in ("init", "migrate", "check"):
        actions.add_parser(action)
    copy = actions.add_parser("copy")
    copy.add_argument("database", type=Path)
    copy.add_argument("uploads", type=Path)
    args = parser.parse_args()
    if (
        Path.cwd() != SERVER.parent.parent
        or os.environ.get("PORTFOLIO_BRANCH") != "dev"
        or os.environ.get("PORTFOLIO_AUTH_MODE") != "local"
    ):
        raise SetupError("Run corepack pnpm dev:db from the repository root on dev/local.")
    if args.action == "init":
        init_settings()
        return
    settings = load_settings()
    if settings.environment != "development":
        raise SetupError("Expected FMR_ENVIRONMENT=development.")
    if args.action == "copy":
        if settings.storage_backend != "local" or not settings.database_url.startswith("sqlite"):
            raise SetupError("Only local SQLite and local uploads can be copied.")
        folder = copy_database(args.database, args.uploads)
        print(f"Created a separate copy at Alembic {head()}. Update the root .env to use it:")
        print(f"FMR_DATABASE_URL=sqlite:///./{folder}/dev.db")
        print(f"FMR_LOCAL_UPLOADS_DIR=./{folder}/uploads")
        print("FMR_AUTO_CREATE_SCHEMA=false")
        return
    prepare_database(settings, migrate=args.action == "migrate")


if __name__ == "__main__":
    try:
        main()
    except SetupError as exc:
        raise SystemExit(str(exc)) from None
    except Exception as exc:
        # Validation errors and SQL parameters may include secrets or user data.
        raise SystemExit(
            f"Development database setup failed ({type(exc).__name__}). Check local settings, files and available space."
        ) from None
