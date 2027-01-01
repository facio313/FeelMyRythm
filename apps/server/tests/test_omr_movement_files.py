from __future__ import annotations

import gzip
import io
import subprocess
import zipfile
from pathlib import Path
from typing import Any
from xml.etree import ElementTree

import pytest
import sqlalchemy as sa
from alembic.config import Config
from fastapi.testclient import TestClient

from alembic import command
from app import omr
from app.config import Settings
from app.main import create_app
from app.models import OmrDraftJob, ScoreAccompaniment, new_id, utcnow
from app.security import hash_password

from .conftest import FakeMailSender, auth
from .test_omr import _upload_pdf, _wait_for_job

FIRST = b'<score-partwise><part id="P1"><measure number="1"/></part></score-partwise>'
SECOND = b"""<score-partwise>
<identification><source>/worker/secret/source</source><miscellaneous>
<miscellaneous-field name="source-file">/worker/tmp/photo</miscellaneous-field>
</miscellaneous></identification>
<part id="P1"><measure number="21"><note><rest/></note></measure></part></score-partwise>"""


def _archive(files: dict[str, bytes], compression: int = zipfile.ZIP_DEFLATED) -> bytes:
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", compression) as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    return data.getvalue()


def test_multiple_movements_keep_only_bounded_valid_numbered_musicxml(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, settings: Settings
) -> None:
    source = tmp_path / "photo.pdf"
    source.write_bytes(b"%PDF")
    output = tmp_path / "out"
    output.mkdir()
    manifest = b'<container><rootfiles><rootfile full-path="internal/extra.xml"/></rootfiles></container>'
    for ordinal in range(1, 11):
        xml = FIRST if ordinal == 1 else SECOND.replace(b'"21"', f'"{ordinal + 19}"'.encode())
        (output / f"source-name.mvt{ordinal}.mxl").write_bytes(
            _archive({"META-INF/container.xml": manifest, "decoy.xml": FIRST, "internal/extra.xml": xml})
        )
    (output / "source-name.mvt3.mxl").write_bytes(b"broken")
    monkeypatch.setattr(subprocess, "run", lambda *args, **kwargs: subprocess.CompletedProcess([], 0))
    result = omr.AudiverisProcessor(settings).process(source, output)
    assert len(result.regions) == 1 and result.music_xml
    assert ElementTree.fromstring(result.music_xml).find(".//measure").get("number") == "1"
    assert result.additional_movement_files
    with zipfile.ZipFile(io.BytesIO(result.additional_movement_files)) as archive:
        ordinals = [2, 4, 5, 6, 7, 8]
        assert archive.namelist() == [f"photo/movement-{number:02}.musicxml" for number in ordinals]
        for number, entry in zip(ordinals, archive.namelist(), strict=True):
            content = archive.read(entry)
            assert b"/worker" not in content and b"source-file" not in content
            assert ElementTree.fromstring(content).find(".//measure").get("number") == str(number + 19)
    assert any("파일 3" in item for item in result.warnings)
    assert any("7개" in item for item in result.warnings)


def test_missing_first_movement_keeps_actual_numbers_across_extensions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, settings: Settings
) -> None:
    source = tmp_path / "작품.pdf"
    source.write_bytes(b"%PDF")
    output = tmp_path / "out"
    output.mkdir()
    (output / "작품.mvt2.musicxml").write_bytes(SECOND)
    (output / "작품.mvt10.mxl").write_bytes(_archive({"file.xml": FIRST}))
    monkeypatch.setattr(subprocess, "run", lambda *args, **kwargs: subprocess.CompletedProcess([], 0))
    result = omr.AudiverisProcessor(settings).process(source, output)
    assert result.music_xml and b'number="21"' in result.music_xml
    assert any("2번 악장" in warning for warning in result.warnings)
    assert result.additional_movement_files
    with zipfile.ZipFile(io.BytesIO(result.additional_movement_files)) as archive:
        assert archive.namelist() == ["작품/movement-10.musicxml"]
    (output / "작품.mvt1.xml").write_bytes(FIRST)
    result = omr.AudiverisProcessor(settings).process(source, output)
    assert result.music_xml and b'number="1"' in result.music_xml
    assert not any("찾지 못해" in warning for warning in result.warnings)


def test_additional_xml_limits_reject_inflated_unsafe_and_partial_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(omr, "MAX_ACCOMPANIMENT_BYTES", 1900)
    monkeypatch.setattr(omr, "MAX_EXTRA_XML_ELEMENTS", 30)
    paths: list[Path] = []
    for ordinal, (ext, data) in enumerate(
        [
            ("mxl", _archive({"score.xml": FIRST + b" " * 2000})),
            (
                "musicxml",
                b'<!DOCTYPE x [<!ENTITY secret "nested">]><score-partwise>&secret;</score-partwise>',
            ),
            ("musicxml", FIRST),
            ("musicxml", b"<foo><measure/></foo>"),
            ("musicxml", b"<score-partwise>" + b"<empty/>" * 40 + b"</score-partwise>"),
            ("musicxml", b"<score-partwise"),
            ("mxl", _archive({"score.xml": FIRST}, zipfile.ZIP_LZMA)),
        ],
        2,
    ):
        path = tmp_path / f"unsafe-original-name.mvt{ordinal}.{ext}"
        path.write_bytes(data)
        paths.append(path)
    warnings: list[str] = []
    result = omr._additional_movements(paths, warnings)
    assert result is not None
    with zipfile.ZipFile(io.BytesIO(result)) as archive:
        assert archive.namelist() == ["movement-04.musicxml"]
    assert len(warnings) == 6

    monkeypatch.setattr(omr, "MAX_ACCOMPANIMENT_BYTES", len(FIRST) * 2 - 1)
    for path in paths[:2]:
        path.write_bytes(FIRST)
    warnings.clear()
    result = omr._additional_movements(paths[1:3], warnings)
    assert result and len(warnings) == 1
    with zipfile.ZipFile(io.BytesIO(result)) as archive:
        assert archive.namelist() == ["movement-03.musicxml"]


def test_only_current_review_candidate_movement_files_can_be_downloaded(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    score = _upload_pdf(client, ensemble)["id"]
    other = _upload_pdf(client, ensemble)["id"]
    api = f"/api/scores/{score}"
    auths = {role: auth(ensemble[role]["accessToken"]) for role in ("leader", "owner", "member", "outsider")}
    bundle = _archive({"movement-02.musicxml": SECOND})
    next_result = omr.OmrDraftResult([], [], FIRST, bundle)

    class Processor:
        def process(self, source: Path, output_dir: Path) -> omr.OmrDraftResult:
            return next_result

    client.app.state.omr_drafts.processor = Processor()
    factory = client.app.state.database.session_factory

    def recognize() -> dict[str, Any]:
        reply = client.post(
            f"{api}/omr-drafts", headers=auths["leader"], json={"expectedMeasureMapRevision": 0}
        )
        assert reply.status_code == 202 and not reply.json()["hasAdditionalMovementFiles"]
        job = _wait_for_job(client, reply.json()["id"], ensemble["leader"]["accessToken"])
        assert job["status"] == "succeeded"
        return job

    job = recognize()
    assert job["hasAdditionalMovementFiles"]
    path = f"{api}/omr-drafts/{job['id']}/movement-files"
    for role in ("leader", "owner"):
        download = client.get(path, headers=auths[role])
        assert download.status_code == 200 and download.content == bundle
        assert download.headers["content-type"] == "application/zip"
        assert "no-store" in download.headers["cache-control"]
        assert download.headers["content-disposition"] == 'attachment; filename="additional-movements.zip"'
        assert client.get(f"{api}/omr-drafts/latest", headers=auths[role]).json()[
            "hasAdditionalMovementFiles"
        ]
    assert client.get(path).status_code == 401
    for role in ("member", "outsider"):
        assert client.get(path, headers=auths[role]).status_code == 403
    assert not client.get(f"/api/omr-drafts/{job['id']}", headers=auths["member"]).json()[
        "hasAdditionalMovementFiles"
    ]
    assert client.get(path.replace(score, other), headers=auths["leader"]).status_code == 404
    with factory() as db:
        current = db.get(OmrDraftJob, job["id"])
        assert "additional_movement_files" in sa.inspect(current).unloaded

    # Later geometry-only job has no primary candidate. The existing one is still reviewable.
    next_result = omr.OmrDraftResult([], ["geometry only"])
    geometry_only = recognize()
    assert not geometry_only["hasAdditionalMovementFiles"]
    assert geometry_only["retainedMovementJobId"] == job["id"]
    retained = client.get(path, headers=auths["leader"])
    assert retained.status_code == 200 and retained.content == bundle
    assert (
        client.get(path.replace(job["id"], geometry_only["id"]), headers=auths["leader"]).status_code == 404
    )
    assert (
        client.get(f"/api/omr-drafts/{geometry_only['id']}", headers=auths["member"]).json()[
            "retainedMovementJobId"
        ]
        is None
    )

    class Failure:
        def process(self, source: Path, output_dir: Path) -> omr.OmrDraftResult:
            raise omr.OmrProcessingError("timed out")

    processor = client.app.state.omr_drafts.processor
    client.app.state.omr_drafts.processor = Failure()
    failed = client.post(
        f"{api}/omr-drafts", headers=auths["leader"], json={"expectedMeasureMapRevision": 0}
    ).json()
    assert _wait_for_job(client, failed["id"], ensemble["leader"]["accessToken"])["status"] == "failed"
    assert (
        client.get(f"{api}/omr-drafts/latest", headers=auths["owner"]).json()["retainedMovementJobId"]
        == job["id"]
    )
    client.app.state.omr_drafts.processor = processor
    assert client.get(path, headers=auths["leader"]).status_code == 200
    approved = client.put(
        f"{api}/accompaniment",
        headers=auths["leader"],
        json={"draftJobId": job["id"], "expectedApprovedJobId": None},
    )
    assert approved.status_code == 204
    before = client.get(f"{api}/accompaniment", headers=auths["member"]).json()

    next_result = omr.OmrDraftResult([], [], FIRST)
    single = recognize()
    assert not single["hasAdditionalMovementFiles"]
    assert client.get(path, headers=auths["leader"]).status_code == 404
    assert not client.get(f"/api/omr-drafts/{job['id']}", headers=auths["leader"]).json()[
        "hasAdditionalMovementFiles"
    ]
    assert client.get(path.replace(job["id"], single["id"]), headers=auths["owner"]).status_code == 404
    with factory() as db:
        old = db.get(OmrDraftJob, job["id"])
        assert old.additional_movement_files is None
        # An old rolling worker may leave an attachment on an obsolete row. The pointer must still match.
        old.additional_movement_files = bundle
        db.commit()
    assert client.get(path, headers=auths["leader"]).status_code == 404

    # Reject only the optional binary write; flushing the first result and cleaning up the old data still commit.
    with factory() as db:
        db.execute(
            sa.text("""CREATE TRIGGER reject_blob BEFORE UPDATE OF additional_movement_files ON omr_draft_jobs
            WHEN NEW.additional_movement_files IS NOT NULL BEGIN SELECT RAISE(ABORT, 'attachment rejected'); END;""")
        )
        db.commit()
    next_result = omr.OmrDraftResult([], [], FIRST, bundle)
    failed_file = recognize()
    assert not failed_file["hasAdditionalMovementFiles"] and any(
        "ZIP" in warning for warning in failed_file["warnings"]
    )
    assert (
        client.get(
            f"{api}/accompaniment", params={"draftJobId": failed_file["id"]}, headers=auths["owner"]
        ).status_code
        == 200
    )
    assert client.get(f"{api}/accompaniment", headers=auths["member"]).json() == before
    with factory() as db:
        assert db.get(OmrDraftJob, job["id"]).additional_movement_files is None
        db.execute(sa.text("DROP TRIGGER reject_blob"))
        db.commit()

    restored = recognize()
    assert restored["hasAdditionalMovementFiles"]
    assert client.delete(api, headers=auths["leader"]).status_code == 204
    assert client.get(path.replace(job["id"], restored["id"]), headers=auths["leader"]).status_code == 404
    with factory() as db:
        assert db.get(OmrDraftJob, restored["id"]) is None


def test_previous_schema_current_candidate_upgrades_with_no_movement_files(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = Path(__file__).resolve().parents[1]
    cfg = Config(str(root / "alembic.ini"))
    cfg.set_main_option("script_location", str(root / "alembic"))
    monkeypatch.setenv("FMR_DATABASE_URL", settings.database_url)
    monkeypatch.setenv("FMR_ENVIRONMENT", "test")
    command.upgrade(cfg, "bc48e5c7a1d2")
    with TestClient(
        create_app(settings.model_copy(update={"auto_create_schema": False}), mail_sender=FakeMailSender())
    ) as client:
        # Populate the historical schema directly. Current registration queries fields that
        # did not exist when movement archives were first introduced.
        user_id, group, project, piece, score, job_id = (new_id() for _ in range(6))
        email, password = "leader@example.com", new_id()
        with client.app.state.database.session_factory() as db:
            tables = sa.MetaData()

            def seed(table: str, **values: Any) -> None:
                row = sa.Table(table, tables, autoload_with=db.connection())
                if "created_at" in row.c:
                    values.update(created_at=utcnow(), updated_at=utcnow())
                db.execute(row.insert().values(**values))

            seed(
                "users",
                id=user_id,
                email=email,
                display_name="Leader",
                password_hash=hash_password(password),
                email_verified_at=utcnow(),
                is_active=True,
                auth_generation=0,
            )
            seed("groups", id=group, name="Group", description="")
            seed(
                "group_members",
                id=new_id(),
                group_id=group,
                user_id=user_id,
                joined_at=utcnow(),
                role="leader",
            )
            seed("projects", id=project, group_id=group, name="Project", description="")
            seed("repertoire_items", id=piece, project_id=project, title="Piece", composer="", notes="")
            seed(
                "scores",
                id=score,
                repertoire_id=piece,
                kind="full",
                instrument="",
                filename="score.pdf",
                content_type="application/pdf",
                storage_key="score.pdf",
                upload_status="ready",
                created_by_id=user_id,
            )
            jobs = sa.Table("omr_draft_jobs", sa.MetaData(), autoload_with=db.connection())
            assert "additional_movement_files" not in jobs.c
            db.execute(
                jobs.insert().values(
                    id=job_id,
                    score_id=score,
                    requested_by_id=user_id,
                    expected_measure_map_revision=0,
                    status="succeeded",
                    regions=[],
                    warnings=["old"],
                    created_at=utcnow(),
                    updated_at=utcnow(),
                )
            )
            db.add(ScoreAccompaniment(score_id=score, draft_job_id=job_id, draft_xml=gzip.compress(FIRST)))
            db.commit()
        command.upgrade(cfg, "head")
        login = client.post("/api/auth/login", json={"email": email, "password": password})
        assert login.status_code == 200, login.text
        headers = auth(login.json()["accessToken"])
        reply = client.get(f"/api/omr-drafts/{job_id}", headers=headers)
        assert reply.status_code == 200 and reply.json()["warnings"] == ["old"]
        assert not reply.json()["hasAdditionalMovementFiles"]
        assert (
            client.get(f"/api/scores/{score}/omr-drafts/{job_id}/movement-files", headers=headers).status_code
            == 404
        )
        assert (
            client.get(
                f"/api/scores/{score}/accompaniment", headers=headers, params={"draftJobId": job_id}
            ).status_code
            == 200
        )


def test_old_job_finishing_later_cannot_replace_the_newer_primary_or_attachment(
    client: TestClient, ensemble: dict[str, Any]
) -> None:
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    score = _upload_pdf(client, ensemble)["id"]
    manager = client.app.state.omr_drafts
    factory = client.app.state.database.session_factory
    headers = auth(ensemble["leader"]["accessToken"])
    started = Event()
    finish = Event()
    newer_archive = _archive({"movement-02.musicxml": SECOND})
    older_archive = _archive({"movement-02.musicxml": FIRST})

    class DelayedProcessor:
        def process(self, source: Path, output_dir: Path) -> omr.OmrDraftResult:
            if not started.is_set():
                started.set()
                assert finish.wait(4)
                return omr.OmrDraftResult([], [], FIRST, older_archive)
            return omr.OmrDraftResult([], [], SECOND, newer_archive)

    manager.processor = DelayedProcessor()
    jobs = []
    with factory() as db:
        for rev in (0, 1):
            job = OmrDraftJob(
                score_id=score,
                requested_by_id=ensemble["leader"]["user"]["id"],
                expected_measure_map_revision=rev,
            )
            db.add(job)
            db.flush()
            jobs.append(job.id)
        db.commit()
    older, newer = jobs
    with ThreadPoolExecutor(max_workers=2) as workers:
        pending = workers.submit(manager._process_job, older)
        try:
            assert started.wait(2)
            workers.submit(manager._process_job, newer).result(timeout=4)
        finally:
            finish.set()
        pending.result(timeout=4)

    path = f"/api/scores/{score}"
    for job, expected in ((older, False), (newer, True)):
        result = client.get(f"/api/omr-drafts/{job}", headers=headers).json()
        assert result["status"] == "succeeded" and result["hasAdditionalMovementFiles"] is expected
    assert client.get(f"{path}/omr-drafts/{older}/movement-files", headers=headers).status_code == 404
    assert client.get(f"{path}/omr-drafts/{newer}/movement-files", headers=headers).content == newer_archive
    with factory() as db:
        assert gzip.decompress(db.get(ScoreAccompaniment, score).draft_xml) == SECOND
        assert db.get(OmrDraftJob, older).additional_movement_files is None
