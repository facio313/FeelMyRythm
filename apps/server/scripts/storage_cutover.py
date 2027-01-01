"""Read-only final check of two frozen, independent object exports against DB snapshots."""

import argparse
import csv
import os
import sys
from pathlib import Path

from scripts.verify_recovery import digest

COLUMNS = ["kind", "storage_key", "size_bytes", "status"]


def read_snapshot(path: Path) -> tuple[dict[str, int | None], set[str]]:
    ready: dict[str, int | None] = {}
    deleted: set[str] = set()
    with path.open(encoding="utf-8-sig", newline="") as stream:
        rows = csv.DictReader(stream, strict=True)
        if rows.fieldnames != COLUMNS:
            raise ValueError("invalid database export")
        for row in rows:
            key = row["storage_key"]
            if (
                not key
                or None in row
                or None in row.values()
                or "\\" in key
                or "\x00" in key
                or any(part in {"", ".", ".."} for part in key.split("/"))
                or key in ready
                or key in deleted
            ):
                raise ValueError("invalid or ambiguous database object key")
            if row["kind"] == "score" and row["status"] == "ready":
                size = row["size_bytes"]
                if size and (not size.isdecimal() or int(size) <= 0):
                    raise ValueError("invalid object size")
                ready[key] = int(size) if size else None
            elif row["kind"] == "deletion" and row["status"] == "completed" and not row["size_bytes"]:
                deleted.add(key)
            else:
                raise ValueError("unfinished transfers, cleanup jobs or unexpected rows")
    return ready, deleted


def _unreadable(error: OSError) -> None:
    raise error


def object_keys(root: Path) -> set[str]:
    keys: set[str] = set()
    for current, directories, files in os.walk(root, onerror=_unreadable):
        folder = Path(current)
        if any((folder / name).is_symlink() for name in directories):
            raise ValueError("symbolic link in export")
        for name in files:
            path = folder / name
            if path.is_symlink() or not path.is_file():
                raise ValueError("irregular object in export")
            keys.add(path.relative_to(root).as_posix())
    return keys


def verify(before: Path, after: Path, source: Path, target: Path, *, frozen: bool) -> int:
    if not frozen or before.samefile(after):
        raise ValueError("independent before/after exports and a write freeze are required")
    if any(not folder.is_dir() or folder.is_symlink() for folder in (source, target)):
        raise ValueError("invalid export directory")
    source, target = source.resolve(), target.resolve()
    if source.is_relative_to(target) or target.is_relative_to(source):
        raise ValueError("exports must be separate")
    ready, deleted = read_snapshot(before)
    if read_snapshot(after) != (ready, deleted):
        raise ValueError("database changed during final synchronization")
    for side, root in (("source", source), ("target", target)):
        observed = object_keys(root)
        missing = ready.keys() - observed
        extra = observed - ready.keys()
        if missing or extra:
            raise ValueError(
                f"{side} missing={len(missing)} extra={len(extra)} deleted={len(extra & deleted)}"
            )
    for key, expected in ready.items():
        left, right = source / key, target / key
        if left.samefile(right):
            raise ValueError("object exports are not independent")
        if expected is not None and left.stat().st_size != expected:
            raise ValueError("source size differs from database")
        if left.stat().st_size != right.stat().st_size or digest(left) != digest(right):
            raise ValueError("target size or contents differ")
    return len(ready)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before", type=Path, required=True)
    parser.add_argument("--after", type=Path, required=True)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--target", type=Path, required=True)
    parser.add_argument("--writes-frozen", action="store_true", required=True)
    args = parser.parse_args()
    try:
        count = verify(args.before, args.after, args.source, args.target, frozen=args.writes_frozen)
    except (OSError, csv.Error, UnicodeError) as error:
        print(f"Cutover blocked. Unreadable export ({type(error).__name__}).", file=sys.stderr)
        return 1
    except ValueError as error:
        print(f"Cutover blocked. {error}", file=sys.stderr)
        return 1
    print(f"Compared {count} ready objects. Keep writes frozen until application checks pass.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
