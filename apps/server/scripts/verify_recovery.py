"""Pair an offline database dump with a frozen uploads copy. No server or workers run here."""

import argparse
import csv
import hashlib
import json
import os
import sys
from pathlib import Path
from typing import Any


def digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def inventory(rows: Path, uploads: Path, dump: Path) -> dict[str, Any]:
    root = uploads.resolve(strict=True)
    if not root.is_dir() or not dump.is_file() or dump.stat().st_size == 0:
        raise ValueError("missing input")
    ready: dict[str, dict[str, int | str]] = {}
    with rows.open(encoding="utf-8-sig", newline="") as source:
        reader = csv.DictReader(source)
        if reader.fieldnames != ["storage_key", "size_bytes"]:
            raise ValueError("expected the ready-score CSV header")
        for record in reader:
            key = record["storage_key"]
            if not key or None in record or any(part in ("", ".", "..") for part in key.split("/")):
                raise ValueError("invalid object key")
            path = root
            for part in key.split("/"):
                path /= part
                if path.is_symlink():
                    raise ValueError("a storage key contains a symbolic link")
            if root not in path.resolve(strict=True).parents or not path.is_file():
                raise ValueError("not a regular file under the uploads root")
            size = path.stat().st_size
            if record["size_bytes"] and int(record["size_bytes"]) != size:
                raise ValueError("score size does not match database")
            key_id = hashlib.sha256(key.encode()).hexdigest()
            if key_id in ready:
                raise ValueError("duplicate score object")
            ready[key_id] = {"size": size, "sha256": digest(path)}
    return {"version": 1, "dump_sha256": digest(dump), "ready": ready}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rows", required=True, type=Path)
    parser.add_argument("--uploads", required=True, type=Path)
    parser.add_argument("--dump", required=True, type=Path)
    command = parser.add_mutually_exclusive_group(required=True)
    command.add_argument("--record", type=Path)
    command.add_argument("--compare", type=Path)
    args = parser.parse_args()
    try:
        result = inventory(args.rows, args.uploads, args.dump)
        if args.record:
            with os.fdopen(os.open(args.record, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as out:
                json.dump(result, out, sort_keys=True)
        elif json.loads(args.compare.read_text(encoding="utf-8")) != result:
            print("Mismatch between dump, database rows or object contents.", file=sys.stderr)
            return 1
        print(f"Checked {len(result['ready'])} ready objects.")
        return 0
    except (ValueError, TypeError, OSError, csv.Error) as error:
        print(f"Recovery verification failed ({type(error).__name__}).", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
