"""Space budget for simultaneous staged uploads and atomic promotion on the same volume."""

from __future__ import annotations

import errno
import os
import shutil
from dataclasses import dataclass
from pathlib import Path

from .config import Settings

LOCAL_TRANSFER_LIMIT = 4
LOCAL_PROMOTION_LIMIT = 4


def is_storage_full(error: OSError) -> bool:
    return error.errno in (errno.ENOSPC, getattr(errno, "EDQUOT", errno.ENOSPC)) or getattr(
        error, "winerror", None
    ) in (39, 112)


@dataclass(frozen=True)
class StorageCapacity:
    free_bytes: int
    available_files: int | None
    required_bytes: int
    required_files: int

    @property
    def sufficient(self) -> bool:
        return self.free_bytes >= self.required_bytes and (
            self.available_files is None or self.available_files >= self.required_files
        )

    def summary(self) -> str:
        files = self.available_files if self.available_files is not None else "unreported"
        return f"available/required bytes {self.free_bytes}/{self.required_bytes}, files {files}/{self.required_files}"


def available(root: Path) -> tuple[int, int | None]:
    if hasattr(os, "statvfs"):
        stats = os.statvfs(root)
        return stats.f_bavail * (stats.f_frsize or stats.f_bsize), stats.f_favail if stats.f_files else None
    return shutil.disk_usage(root).free, None


def local_capacity(settings: Settings) -> StorageCapacity:
    remaining, files = available(settings.local_uploads_dir)
    concurrent = LOCAL_TRANSFER_LIMIT + LOCAL_PROMOTION_LIMIT
    # Per operation, allow one temporary object and its staging/final directories.
    return StorageCapacity(
        remaining, files, concurrent * settings.max_upload_bytes + 16 * 1024**2, concurrent * 5 + 8
    )
