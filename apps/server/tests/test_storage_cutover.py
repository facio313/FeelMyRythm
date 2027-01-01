import csv
import shutil
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.models import Score, StorageDeletionJob, utcnow
from app.storage import LocalObjectStorage
from app.storage_lifecycle import StorageLifecycleWorker
from scripts.storage_cutover import COLUMNS, verify

from .conftest import auth
from .test_scores_logs_musicxml import _uploaded_score


def export_snapshot(client: TestClient, path: Path) -> Path:
    with client.app.state.database.session_factory() as db, path.open("w", newline="") as stream:
        rows = csv.writer(stream)
        rows.writerow(COLUMNS)
        for score in db.scalars(select(Score)):
            rows.writerow(["score", score.storage_key, score.size_bytes, score.upload_status])
        for job in db.scalars(select(StorageDeletionJob)):
            rows.writerow(["deletion", job.storage_key, None, job.status])
    return path


def test_cutover_blocks_live_copy_with_late_upload_and_retried_deletion(
    client: TestClient, ensemble: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    state = client.app.state
    store: LocalObjectStorage = state.storage
    source, mirror = store.root, tmp_path / "isolated-object-export"
    worker: StorageLifecycleWorker = state.storage_lifecycle
    first = _uploaded_score(client, ensemble, filename="obsolete.pdf")
    _uploaded_score(client, ensemble, filename="retained.pdf")
    assert worker.run_once() == 2
    baseline = export_snapshot(client, tmp_path / "baseline.csv")
    shutil.copytree(source, mirror)
    headers = auth(ensemble["leader"]["accessToken"])
    payload = b"%PDF-1.7\nnew part"
    url = f"/api/repertoire/{ensemble['repertoire']['id']}/scores/presign"
    presign = client.post(
        url,
        headers=headers,
        json={
            "filename": "late.pdf",
            "contentType": "application/pdf",
            "sizeBytes": len(payload),
            "kind": "full",
        },
    )
    assert presign.status_code == 201
    upload = presign.json()
    assert client.put(upload["uploadUrl"], content=payload, headers=upload["headers"]).status_code == 204
    pending = export_snapshot(client, tmp_path / "pending.csv")
    with pytest.raises(ValueError, match="unfinished"):
        verify(baseline, pending, source, mirror, frozen=True)
    assert client.post(
        f"/api/scores/{upload['scoreId']}/complete", headers=headers, json={"sizeBytes": len(payload)}
    ).is_success
    assert client.delete(f"/api/scores/{first['id']}", headers=headers).status_code == 204

    def fail_delete(_key: str) -> None:
        raise OSError("transient failure")

    with monkeypatch.context() as scoped:
        scoped.setattr(store, "delete", fail_delete)
        assert worker.run_once() >= 2
    retry = export_snapshot(client, tmp_path / "retry.csv")
    with pytest.raises(ValueError, match="unfinished"):
        verify(baseline, retry, source, mirror, frozen=True)
    later = StorageLifecycleWorker(
        state.database, store, state.settings, clock=lambda: utcnow() + timedelta(days=2)
    )
    assert later.run_once() >= 2
    frozen = export_snapshot(client, tmp_path / "before.csv")
    after = export_snapshot(client, tmp_path / "after.csv")
    with pytest.raises(ValueError, match="database changed"):
        verify(baseline, after, source, mirror, frozen=True)
    with pytest.raises(ValueError, match="missing=1 extra=1 deleted=1"):
        verify(frozen, after, source, mirror, frozen=True)
    # The operator reconciles the isolated export while writes remain frozen.
    for path in mirror.rglob("*.pdf"):
        if not (source / path.relative_to(mirror)).exists():
            path.unlink()
    shutil.copytree(source, mirror, dirs_exist_ok=True)
    with pytest.raises(ValueError, match="write freeze"):
        verify(frozen, after, source, mirror, frozen=False)
    assert verify(frozen, after, source, mirror, frozen=True) == 2
    assert verify(frozen, after, mirror, source, frozen=True) == 2
    damaged = next(mirror.rglob("*.pdf"))
    damaged.write_bytes(b"!" * damaged.stat().st_size)
    with pytest.raises(ValueError, match="contents differ"):
        verify(frozen, after, source, mirror, frozen=True)


def test_cutover_rejects_pending_jobs_aliases_and_leftover_uploads(tmp_path: Path) -> None:
    before, after = tmp_path / "before.csv", tmp_path / "after.csv"
    left, right = tmp_path / "left", tmp_path / "right"
    left.mkdir()
    right.mkdir()
    header = ",".join(COLUMNS) + "\n"
    before.write_text(header)
    after.write_text(header + "deletion,old,,leased\n")
    with pytest.raises(ValueError, match="unfinished"):
        verify(before, after, left, right, frozen=True)
    after.write_text(header)
    with pytest.raises(ValueError, match="independent"):
        verify(before, before, left, right, frozen=True)
    with pytest.raises(ValueError, match="separate"):
        verify(before, after, left, left, frozen=True)
    (left / ".uploading").mkdir()
    temporary = left / ".uploading" / "uncommitted.part"
    temporary.write_bytes(b"pending")
    with pytest.raises(ValueError, match="extra=1"):
        verify(before, after, left, right, frozen=True)
    temporary.unlink()
    (right / "outside").symlink_to(before)
    with pytest.raises(ValueError, match="irregular"):
        verify(before, after, left, right, frozen=True)
