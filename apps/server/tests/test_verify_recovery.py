from pathlib import Path

import pytest

from scripts.verify_recovery import inventory


def test_recovery_manifest_detects_missing_changed_rekeyed_and_truncated_files(tmp_path: Path) -> None:
    root = tmp_path / "uploads"
    root.mkdir()
    rows = tmp_path / "ready.csv"
    dump = tmp_path / "snapshot.dump"
    dump.write_bytes(b"example dump")
    rows.write_text("storage_key,size_bytes\nsheet,4\n", encoding="utf-8")
    target = root / "sheet"
    target.write_bytes(b"abcd")
    expected = inventory(rows, root, dump)
    target.write_bytes(b"efgh")
    assert inventory(rows, root, dump) != expected
    target.write_bytes(b"abc")
    with pytest.raises(ValueError):
        inventory(rows, root, dump)
    target.write_bytes(b"abcd")
    target.rename(root / "renamed")
    with pytest.raises(FileNotFoundError):
        inventory(rows, root, dump)
    rows.write_text("storage_key,size_bytes\nrenamed,4\n", encoding="utf-8")
    assert inventory(rows, root, dump) != expected
    target.symlink_to(dump)
    rows.write_text("storage_key,size_bytes\nsheet,\n", encoding="utf-8")
    with pytest.raises(ValueError):
        inventory(rows, root, dump)
