from __future__ import annotations

import gzip
import os
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from alembic.config import Config
from sqlalchemy import create_engine, delete, inspect, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError

from alembic import command
from app.config import Settings
from app.db import Database
from app.models import Base, StorageDeletionJob, utcnow
from app.storage_lifecycle import StorageLifecycleWorker


def _create_legacy_database(database_url: str) -> tuple[str, str]:
    parsed = make_url(database_url)
    database_name = f"fmr_legacy_{uuid.uuid4().hex}"
    admin_engine = create_engine(
        parsed.set(database="postgres"),
        isolation_level="AUTOCOMMIT",
    )
    try:
        with admin_engine.connect() as connection:
            connection.exec_driver_sql(f'CREATE DATABASE "{database_name}"')
    finally:
        admin_engine.dispose()
    return (
        parsed.set(database=database_name).render_as_string(hide_password=False),
        database_name,
    )


def _drop_temporary_database(database_url: str, database_name: str) -> None:
    parsed = make_url(database_url)
    admin_engine = create_engine(
        parsed.set(database="postgres"),
        isolation_level="AUTOCOMMIT",
    )
    try:
        with admin_engine.connect() as connection:
            connection.execute(
                text(
                    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                    "WHERE datname = :database_name AND pid <> pg_backend_pid()"
                ),
                {"database_name": database_name},
            )
            connection.exec_driver_sql(f'DROP DATABASE IF EXISTS "{database_name}"')
    finally:
        admin_engine.dispose()


def _seed_pre_alembic_schema(database_url: str) -> None:
    statements = (
        """
        CREATE TABLE users (
            id VARCHAR(32) PRIMARY KEY,
            email VARCHAR(255) NOT NULL UNIQUE,
            password_hash VARCHAR(128) NOT NULL,
            display_name VARCHAR(64) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL
        )
        """,
        """
        CREATE TABLE groups (
            id VARCHAR(32) PRIMARY KEY,
            name VARCHAR(128) NOT NULL,
            owner_id VARCHAR(32) NOT NULL REFERENCES users(id)
        )
        """,
        """
        CREATE TABLE group_members (
            group_id VARCHAR(32) NOT NULL REFERENCES groups(id),
            user_id VARCHAR(32) NOT NULL REFERENCES users(id),
            role VARCHAR(16) NOT NULL,
            PRIMARY KEY (group_id, user_id)
        )
        """,
        """
        CREATE TABLE projects (
            id VARCHAR(32) PRIMARY KEY,
            group_id VARCHAR(32) NOT NULL REFERENCES groups(id),
            name VARCHAR(128) NOT NULL,
            description TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE repertoire_items (
            id VARCHAR(32) PRIMARY KEY,
            project_id VARCHAR(32) NOT NULL REFERENCES projects(id),
            title VARCHAR(255) NOT NULL,
            composer VARCHAR(128) NOT NULL
        )
        """,
        """
        CREATE TABLE tempo_maps (
            id VARCHAR(32) PRIMARY KEY,
            repertoire_id VARCHAR(32) NOT NULL UNIQUE REFERENCES repertoire_items(id),
            revision INTEGER NOT NULL,
            data JSON NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL
        )
        """,
        """
        CREATE TABLE scores (
            id VARCHAR(32) PRIMARY KEY,
            repertoire_id VARCHAR(32) NOT NULL REFERENCES repertoire_items(id),
            kind VARCHAR(8) NOT NULL,
            instrument VARCHAR(64) NOT NULL,
            filename VARCHAR(255) NOT NULL,
            stored_name VARCHAR(64) NOT NULL,
            content_type VARCHAR(128) NOT NULL,
            measure_map JSON,
            measure_number_offset INTEGER NOT NULL
        )
        """,
        """
        CREATE TABLE annotations (
            id VARCHAR(32) PRIMARY KEY,
            score_id VARCHAR(32) NOT NULL REFERENCES scores(id),
            user_id VARCHAR(32) NOT NULL REFERENCES users(id),
            scope VARCHAR(16) NOT NULL,
            data JSON NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL,
            UNIQUE (score_id, user_id, scope)
        )
        """,
        """
        CREATE TABLE practice_logs (
            id VARCHAR(32) PRIMARY KEY,
            repertoire_id VARCHAR(32) NOT NULL REFERENCES repertoire_items(id),
            user_id VARCHAR(32) NOT NULL REFERENCES users(id),
            content TEXT NOT NULL,
            anchors JSON NOT NULL,
            created_at TIMESTAMPTZ NOT NULL
        )
        """,
        """
        CREATE TABLE todos (
            id VARCHAR(32) PRIMARY KEY,
            repertoire_id VARCHAR(32) NOT NULL REFERENCES repertoire_items(id),
            content TEXT NOT NULL,
            assignee VARCHAR(64) NOT NULL,
            done BOOLEAN NOT NULL
        )
        """,
        """
        CREATE TABLE device_calibrations (
            id VARCHAR(32) PRIMARY KEY,
            user_id VARCHAR(32) NOT NULL REFERENCES users(id),
            device_label VARCHAR(128) NOT NULL,
            output_label VARCHAR(128) NOT NULL,
            offset_ms INTEGER NOT NULL,
            UNIQUE (user_id, device_label, output_label)
        )
        """,
        """
        INSERT INTO users VALUES (
            'uuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuu',
            'legacy@example.com',
            'legacy-password-hash',
            'Legacy user',
            CURRENT_TIMESTAMP
        )
        """,
        """
        INSERT INTO groups VALUES (
            'gggggggggggggggggggggggggggggggg',
            'Legacy group',
            'uuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuu'
        )
        """,
        """
        INSERT INTO group_members VALUES (
            'gggggggggggggggggggggggggggggggg',
            'uuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuu',
            'member'
        )
        """,
        """
        INSERT INTO projects VALUES (
            'pppppppppppppppppppppppppppppppp',
            'gggggggggggggggggggggggggggggggg',
            'Legacy project',
            'Preserved description'
        )
        """,
        """
        INSERT INTO repertoire_items VALUES (
            'rrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrr',
            'pppppppppppppppppppppppppppppppp',
            'Legacy piece',
            'Legacy composer'
        )
        """,
        """
        INSERT INTO tempo_maps VALUES (
            'tttttttttttttttttttttttttttttttt',
            'rrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrr',
            3,
            '{"segments": []}'::json,
            CURRENT_TIMESTAMP
        )
        """,
        """
        INSERT INTO scores VALUES (
            'ssssssssssssssssssssssssssssssss',
            'rrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrr',
            'full',
            'Orchestra',
            'legacy.pdf',
            'stored-legacy.pdf',
            'application/pdf',
            '[{"measure": 1}]'::json,
            4
        )
        """,
        """
        INSERT INTO annotations VALUES (
            'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            'ssssssssssssssssssssssssssssssss',
            'uuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuu',
            'private',
            '{"strokes": []}'::json,
            CURRENT_TIMESTAMP
        )
        """,
        """
        INSERT INTO practice_logs VALUES (
            'llllllllllllllllllllllllllllllll',
            'rrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrr',
            'uuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuu',
            'Preserved practice log',
            '[]'::json,
            CURRENT_TIMESTAMP
        )
        """,
        """
        INSERT INTO todos VALUES (
            'oooooooooooooooooooooooooooooooo',
            'rrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrr',
            'Preserved todo',
            'Legacy user',
            FALSE
        )
        """,
        """
        INSERT INTO device_calibrations VALUES (
            'cccccccccccccccccccccccccccccccc',
            'uuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuu',
            'legacy-device',
            'default',
            7
        )
        """,
    )
    engine = create_engine(database_url)
    try:
        with engine.begin() as connection:
            for statement in statements:
                connection.exec_driver_sql(statement)
    finally:
        engine.dispose()


def test_initial_migration_reaches_head_on_postgresql(monkeypatch: pytest.MonkeyPatch) -> None:
    database_url = os.environ.get("FMR_POSTGRES_TEST_URL")
    if not database_url:
        pytest.skip("FMR_POSTGRES_TEST_URL is not configured")

    server_root = Path(__file__).resolve().parents[1]
    monkeypatch.chdir(server_root)
    monkeypatch.setenv("FMR_ENVIRONMENT", "test")
    monkeypatch.setenv("FMR_DATABASE_URL", database_url)
    configuration = Config(str(server_root / "alembic.ini"))

    command.upgrade(configuration, "head")

    engine = create_engine(database_url)
    try:
        tables = set(inspect(engine).get_table_names())
        assert set(Base.metadata.tables) <= tables
        assert "alembic_version" in tables
    finally:
        engine.dispose()


def test_pre_alembic_production_schema_is_migrated_without_losing_rows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    database_url = os.environ.get("FMR_POSTGRES_TEST_URL")
    if not database_url:
        pytest.skip("FMR_POSTGRES_TEST_URL is not configured")

    legacy_url, database_name = _create_legacy_database(database_url)
    server_root = Path(__file__).resolve().parents[1]
    try:
        _seed_pre_alembic_schema(legacy_url)
        monkeypatch.chdir(server_root)
        monkeypatch.setenv("FMR_ENVIRONMENT", "test")
        monkeypatch.setenv("FMR_DATABASE_URL", legacy_url)
        configuration = Config(str(server_root / "alembic.ini"))
        command.upgrade(configuration, "b718c2d90ea4")

        engine = create_engine(legacy_url)
        try:
            with engine.begin() as connection:
                connection.execute(
                    text(
                        "INSERT INTO shared_practice_versions "
                        "(id, score_id, name, tempo_map_revision, start_measure, with_count_in, "
                        "selected_part_ids, created_at) "
                        "SELECT 'previous-version', id, 'Old practice', 1, 3, false, '[]', now() FROM scores"
                    )
                )
            command.upgrade(configuration, "head")
            database_inspector = inspect(engine)
            assert set(Base.metadata.tables) <= set(database_inspector.get_table_names())
            assert "fmr_legacy" not in database_inspector.get_schema_names()
            with engine.connect() as connection:
                assert connection.execute(
                    text(
                        "SELECT name, start_measure, practice_speed_percent, practice_loop, kind, instrument, concert_a_hz "
                        "FROM shared_practice_versions"
                    )
                ).one() == ("Old practice", 3, 100, None, None, None, 440)
                assert connection.scalar(text("SELECT COUNT(*) FROM users")) == 1
                assert connection.scalar(text("SELECT COUNT(*) FROM groups")) == 1
                assert connection.scalar(text("SELECT COUNT(*) FROM group_members")) == 1
                assert connection.scalar(text("SELECT role FROM group_members")) == "owner"
                assert connection.scalar(text("SELECT revision FROM tempo_map_revisions")) == 3
                assert connection.scalar(text("SELECT COUNT(*) FROM scores")) == 1
                assert connection.scalar(text("SELECT storage_key FROM scores")) == ("stored-legacy.pdf")
                assert connection.scalar(text("SELECT measure_number_offset FROM measure_maps")) == 4
                assert connection.scalar(text("SELECT COUNT(*) FROM annotations")) == 1
                assert connection.scalar(text("SELECT content FROM practice_logs")) == (
                    "Preserved practice log"
                )
                assert connection.scalar(text("SELECT content FROM todos")) == "Preserved todo"
                assert connection.scalar(text("SELECT device_fingerprint FROM device_calibrations")) == (
                    "legacy-device"
                )
                assert connection.scalar(text("SELECT password_hash FROM users")) is None
                assert connection.scalar(text("SELECT sso_subject FROM users")) is None
            with engine.begin() as connection:
                connection.execute(
                    text(
                        "UPDATE users SET sso_subject = 'central-legacy' "
                        "WHERE id = 'uuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuu'"
                    )
                )
            with pytest.raises(DBAPIError, match="sso_subject is immutable"):
                with engine.begin() as connection:
                    connection.execute(
                        text(
                            "UPDATE users SET sso_subject = 'central-reassigned' "
                            "WHERE id = 'uuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuu'"
                        )
                    )
        finally:
            engine.dispose()
    finally:
        _drop_temporary_database(database_url, database_name)


def test_postgresql_assignment_edit_and_removal_share_lock_order(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    from inspect import unwrap

    from fastapi.testclient import TestClient

    from app.main import create_app

    from .conftest import FakeGoogleVerifier, FakeMailSender, ensemble
    from .test_workspace_groups import _race_assignment_and_removal, _recheck_pending_todo_edit

    url = os.environ.get("FMR_POSTGRES_TEST_URL")
    if not url:
        pytest.skip("FMR_POSTGRES_TEST_URL is not configured")
    isolated, name = _create_legacy_database(url)
    try:
        local = settings.model_copy(update={"database_url": isolated, "auto_create_schema": True})
        with TestClient(
            create_app(local, google_verifier=FakeGoogleVerifier(), mail_sender=FakeMailSender())
        ) as client:
            group = unwrap(ensemble)(client)
            _race_assignment_and_removal(client, group, monkeypatch)
            _recheck_pending_todo_edit(client, group, monkeypatch)
    finally:
        _drop_temporary_database(url, name)


def test_postgresql_workers_claim_disjoint_outbox_batches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    database_url = os.environ.get("FMR_POSTGRES_TEST_URL")
    if not database_url:
        pytest.skip("FMR_POSTGRES_TEST_URL is not configured")

    server_root = Path(__file__).resolve().parents[1]
    monkeypatch.chdir(server_root)
    monkeypatch.setenv("FMR_ENVIRONMENT", "test")
    monkeypatch.setenv("FMR_DATABASE_URL", database_url)
    command.upgrade(Config(str(server_root / "alembic.ini")), "head")
    database = Database(database_url)
    marker = uuid.uuid4().hex
    keys = [f"scores/postgres-claim/{marker}/{index}.pdf" for index in range(10)]
    try:
        with database.session_factory() as db:
            db.add_all(
                [
                    StorageDeletionJob(
                        storage_key=key,
                        reason="postgres-claim-test",
                        status="pending",
                        attempt_count=0,
                        next_attempt_at=utcnow(),
                    )
                    for key in keys
                ]
            )
            db.commit()
        settings = Settings(
            environment="test",
            database_url=database_url,
            storage_worker_enabled=False,
            storage_delete_batch_size=5,
        )

        class NoopStorage:
            def delete(self, storage_key: str) -> None:
                del storage_key

        first = StorageLifecycleWorker(
            database,
            NoopStorage(),  # type: ignore[arg-type]
            settings,
            worker_id="postgres-worker-one",
        )
        second = StorageLifecycleWorker(
            database,
            NoopStorage(),  # type: ignore[arg-type]
            settings,
            worker_id="postgres-worker-two",
        )
        with ThreadPoolExecutor(max_workers=2) as executor:
            first_future = executor.submit(first.claim_due_deletions)
            second_future = executor.submit(second.claim_due_deletions)
        first_claims = first_future.result()
        second_claims = second_future.result()
        first_keys = {claim.storage_key for claim in first_claims}
        second_keys = {claim.storage_key for claim in second_claims}
        assert first_keys.isdisjoint(second_keys)
        assert first_keys | second_keys == set(keys)
    finally:
        with database.session_factory() as db:
            db.execute(delete(StorageDeletionJob).where(StorageDeletionJob.reason == "postgres-claim-test"))
            db.commit()
        database.dispose()


def test_file_source_expansion_preserves_old_omr_and_refuses_a_lossy_downgrade(
    monkeypatch: pytest.MonkeyPatch, settings: Settings
) -> None:
    from fastapi.testclient import TestClient

    from app.main import create_app
    from app.models import ScoreAccompaniment

    from .conftest import FakeMailSender, auth, ensemble
    from .test_accompaniment_files import MIME, XML
    from .test_scores_logs_musicxml import _uploaded_score

    database_url = os.environ.get("FMR_POSTGRES_TEST_URL")
    if not database_url:
        pytest.skip("FMR_POSTGRES_TEST_URL is not configured")
    isolated, database_name = _create_legacy_database(database_url)
    try:
        server_root = Path(__file__).resolve().parents[1]
        cfg = Config(str(server_root / "alembic.ini"))
        cfg.set_main_option("script_location", str(server_root / "alembic"))
        monkeypatch.setenv("FMR_ENVIRONMENT", "test")
        monkeypatch.setenv("FMR_DATABASE_URL", isolated)
        # Create the authenticated parent records with the schema the live app expects.
        # Only the legacy accompaniment is created against the historical schema.
        command.upgrade(cfg, "head")
        local = settings.model_copy(update={"database_url": isolated, "auto_create_schema": False})
        with TestClient(create_app(local, mail_sender=FakeMailSender())) as client:
            group = ensemble.__wrapped__(client)
            leader = auth(group["leader"]["accessToken"])
            score = _uploaded_score(client, group)["id"]
            path = f"/api/scores/{score}/accompaniment"
            raw = gzip.compress(XML.encode())
            command.downgrade(cfg, "c1389aec54d7")
            with client.app.state.database.session_factory() as db:
                db.add(
                    ScoreAccompaniment(
                        score_id=score,
                        draft_job_id="old-draft",
                        draft_xml=raw,
                        approved_job_id="old-approval",
                        approved_xml=raw,
                    )
                )
                db.commit()
            command.upgrade(cfg, "head")
            assert client.get(path, headers=leader).json() == {"jobId": "old-approval", "musicXml": XML}
            assert (
                client.get(path, headers=leader, params={"draftJobId": "old-draft"}).json()["musicXml"] == XML
            )
            share = client.put(
                path + "/file",
                headers={**leader, "Content-Type": MIME},
                params={"filename": "fixed.musicxml", "expectedApprovedJobId": "old-approval"},
                content=XML.encode(),
            )
            assert share.status_code == 200
            with pytest.raises(RuntimeError, match="companion files remain"):
                command.downgrade(cfg, "c1389aec54d7")
            assert client.get(path, headers=leader).json()["fileName"] == "fixed.musicxml"
            current = share.json()["approvedJobId"]
            assert (
                client.put(
                    path, headers=leader, json={"draftJobId": None, "expectedApprovedJobId": current}
                ).status_code
                == 204
            )
            command.downgrade(cfg, "c1389aec54d7")
            with client.app.state.database.session_factory() as db:
                assert db.get_one(ScoreAccompaniment, score).draft_xml == raw
    finally:
        _drop_temporary_database(database_url, database_name)


def test_legacy_validation_preserves_unrecognized_inputs_and_shared_files(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from scripts.prepare_legacy_files import prepare

    url = os.environ.get("FMR_POSTGRES_TEST_URL")
    if not url:
        pytest.skip("FMR_POSTGRES_TEST_URL is not configured")
    database, name = _create_legacy_database(url)
    engine = create_engine(database)
    try:
        _seed_pre_alembic_schema(database)
        server = Path(__file__).resolve().parents[1]
        monkeypatch.chdir(server)
        monkeypatch.setenv("FMR_ENVIRONMENT", "test")
        monkeypatch.setenv("FMR_DATABASE_URL", database)
        cfg = Config(str(server / "alembic.ini"))
        with engine.begin() as db:
            db.exec_driver_sql("ALTER TABLE users ADD COLUMN extra TEXT DEFAULT 'preserved'")
            db.exec_driver_sql("ALTER TABLE groups RENAME COLUMN name TO label")
            db.exec_driver_sql("ALTER TABLE projects ALTER COLUMN name TYPE VARCHAR(200)")
        with pytest.raises(RuntimeError, match="Unsupported pre-Alembic") as error:
            command.upgrade(cfg, "head")
        assert all(
            part in str(error.value)
            for part in ["unexpected extra", "missing name", "type or nullability of name"]
        )
        with engine.begin() as db:
            assert db.scalar(text("SELECT extra FROM users")) == "preserved"
            assert "fmr_legacy" not in inspect(db).get_schema_names()
            db.exec_driver_sql("ALTER TABLE users DROP COLUMN extra")
            db.exec_driver_sql("ALTER TABLE groups RENAME COLUMN label TO name")
            db.exec_driver_sql("ALTER TABLE projects ALTER COLUMN name TYPE VARCHAR(128)")
            db.exec_driver_sql("UPDATE repertoire_items SET title=repeat('곡',255)")
            db.exec_driver_sql("UPDATE scores SET content_type=repeat('m',128)")
            db.exec_driver_sql("""INSERT INTO scores SELECT 'duplicate',repertoire_id,kind,instrument,filename,
                                stored_name, content_type,measure_map,measure_number_offset FROM scores""")
            for uid in ("left", "right"):
                db.execute(
                    text("INSERT INTO users VALUES (:id,:mail,'disabled','Duplicate',CURRENT_TIMESTAMP)"),
                    {"id": uid, "mail": uid + "@example.test"},
                )
                db.execute(text("INSERT INTO group_members SELECT id,:id,'member' FROM groups"), {"id": uid})
            for uid, label in [("ambiguous", "Duplicate"), ("missing", "Former member"), ("empty", " ")]:
                db.execute(
                    text("INSERT INTO todos SELECT :id,id,'Old task',:label,false FROM repertoire_items"),
                    {"id": uid, "label": label},
                )

        with pytest.raises(RuntimeError, match="share 1 object key"):
            command.upgrade(cfg, "head")
        uploads = tmp_path / "restore"
        uploads.mkdir()
        original = uploads / "stored-legacy.pdf"
        original.write_bytes(b"unchanged")
        with engine.begin() as db:
            assert prepare(db, uploads) == 1
            assert list(uploads.iterdir()) == [original]
        with pytest.raises(RuntimeError, match="injected"):
            with engine.begin() as db:
                assert prepare(db, uploads, apply=True) == 1
                raise RuntimeError("injected interruption before commit")
        with engine.begin() as db:
            assert db.scalar(text("SELECT count(DISTINCT stored_name) FROM scores")) == 1
            assert prepare(db, uploads, apply=True) == 1
            assert prepare(db, uploads, apply=True) == 0
        command.upgrade(cfg, "head")
        with engine.begin() as db:
            assert db.scalar(text("SELECT title FROM repertoire_items")) == "곡" * 255
            assert db.scalar(text("SELECT content_type FROM scores LIMIT 1")) == "m" * 128
            todos = {
                key: (aid, old)
                for key, aid, old in db.execute(text("SELECT id,assignee_id,legacy_assignee FROM todos"))
            }
            assert todos == {
                "o" * 32: ("u" * 32, None),
                "ambiguous": (None, "Duplicate"),
                "missing": (None, "Former member"),
                "empty": (None, None),
            }
            keys = list(db.scalars(text("SELECT storage_key FROM scores ORDER BY id")))
            assert len(set(keys)) == 2
            assert all((uploads / key).read_bytes() == b"unchanged" for key in keys)
            assert not (uploads / keys[0]).samefile(uploads / keys[1])
            (uploads / keys[0]).unlink()
            assert (uploads / keys[1]).read_bytes() == b"unchanged"
    finally:
        engine.dispose()
        _drop_temporary_database(url, name)


def test_postgres_migration_waits_for_interrupted_owner_and_two_starters_converge(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import subprocess
    import sys
    import time

    url = os.environ.get("FMR_POSTGRES_TEST_URL")
    if not url:
        pytest.skip("FMR_POSTGRES_TEST_URL is not configured")
    database, name = _create_legacy_database(url)
    engine = create_engine(database)
    processes = []
    try:
        server = Path(__file__).resolve().parents[1]
        monkeypatch.setenv("FMR_DATABASE_URL", database)
        monkeypatch.setenv("FMR_ENVIRONMENT", "test")
        with engine.connect() as held:
            held.execute(text("SELECT pg_advisory_xact_lock(1179472466, 581)"))
            held.execute(text("CREATE TABLE interrupted (id integer)"))
            for _ in range(2):
                processes.append(
                    subprocess.Popen([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=server)
                )
            deadline = time.monotonic() + 45
            while time.monotonic() < deadline:
                waiting = held.scalar(
                    text("""SELECT count(*) FROM pg_locks WHERE locktype='advisory'
                    AND NOT granted AND classid=1179472466 AND objid=581
                    AND database=(SELECT oid FROM pg_database WHERE datname=current_database())""")
                )
                if waiting == 2:
                    break
                assert all(proc.poll() is None for proc in processes)
                time.sleep(0.05)
            assert waiting == 2
            held.rollback()
        assert [proc.wait(timeout=45) for proc in processes] == [0, 0]
        with engine.begin() as db:
            assert not inspect(db).has_table("interrupted")
            assert set(Base.metadata.tables) <= set(inspect(db).get_table_names())
            assert db.scalar(text("SELECT count(*) FROM alembic_version")) == 1
    finally:
        for proc in processes:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=10)
        engine.dispose()
        _drop_temporary_database(url, name)


def test_postgresql_backfill_releases_schema_lock_and_resumes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app import migration_backfill

    database_url = os.environ.get("FMR_POSTGRES_TEST_URL")
    if not database_url:
        pytest.skip("FMR_POSTGRES_TEST_URL is not configured")
    isolated, database_name = _create_legacy_database(database_url)
    engine = create_engine(isolated)
    try:
        _seed_pre_alembic_schema(isolated)
        server = Path(__file__).resolve().parents[1]
        monkeypatch.chdir(server)
        monkeypatch.setenv("FMR_DATABASE_URL", isolated)
        monkeypatch.setenv("FMR_ENVIRONMENT", "test")
        cfg = Config(str(server / "alembic.ini"))
        command.upgrade(cfg, "e0a6b3df4281")
        packed = gzip.compress(
            b'<score-partwise><part-list><score-part id="P1"><part-name>Cello</part-name></score-part></part-list></score-partwise>'
        )
        count = migration_backfill.CHUNK * 8 + 3
        with engine.begin() as db:
            db.execute(
                text(
                    "INSERT INTO practice_accompaniment_sources SELECT 'original', id, 'saved', :packed FROM scores"
                ),
                {"packed": packed},
            )
            db.execute(
                text("""
                INSERT INTO shared_practice_versions
                (id,score_id,name,tempo_map_revision,start_measure,with_count_in,selected_part_ids,
                  approved_job_id,source_id,created_at)
                SELECT lpad(ordinal::text,8,'0'), scores.id,'Before',3,1,false,
                    CAST('["P1","P9"]' AS json),'saved','original',now()
                FROM scores CROSS JOIN generate_series(1,:amount) ordinal
            """),
                {"amount": count},
            )
        original = migration_backfill.pinned_part_names
        probes = []

        def inspect_old_client(job_id: str, raw: bytes) -> dict[str, str]:
            with engine.begin() as db:
                db.execute(text("SET LOCAL lock_timeout='1s'"))
                assert (
                    db.scalar(text("SELECT count(*) FROM shared_practice_versions WHERE name='Before'"))
                    == count
                )
                assert (
                    db.scalar(text("SELECT source_id FROM shared_practice_versions WHERE id='00000001'"))
                    == "original"
                )
                probes.append(
                    db.scalar(
                        text(
                            "SELECT count(*) FROM shared_practice_versions WHERE selected_part_names->>'P1'='Cello'"
                        )
                    )
                )
            if len(probes) == 2:
                raise RuntimeError("injected interruption after one chunk")
            return original(job_id, raw)

        with monkeypatch.context() as patch:
            patch.setattr(migration_backfill, "pinned_part_names", inspect_old_client)
            with pytest.raises(RuntimeError, match="injected interruption"):
                command.upgrade(cfg, "head")
        assert probes == [0, migration_backfill.CHUNK]
        command.upgrade(cfg, "head")
        with engine.begin() as db:
            assert not inspect(db).has_table("fmr_part_name_backfill")
            assert (
                db.scalar(
                    text(
                        "SELECT count(*) FROM shared_practice_versions WHERE selected_part_names->>'P1'='Cello'"
                    )
                )
                == count
            )
            assert (
                db.scalar(
                    text(
                        "SELECT count(*) FROM shared_practice_versions WHERE selected_part_names->>'P9' IS NOT NULL"
                    )
                )
                == 0
            )
            assert db.scalar(text("SELECT music_xml FROM practice_accompaniment_sources")) == packed
    finally:
        engine.dispose()
        _drop_temporary_database(database_url, database_name)
