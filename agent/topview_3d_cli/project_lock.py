"""Per-project write lock held across open -> commit (contract: docs/topview-3d-cli.md)."""
from __future__ import annotations

import os
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from topview_3d_cli.local_errors import LocalProjectError

LOCK_FILE_NAME = ".lock"
LOCK_TIMEOUT_SECONDS = 30.0
POLL_SECONDS = 0.05

# lock key -> nesting depth; the same process may re-enter (restore -> apply_operations).
_HELD: dict[str, int] = {}


def _try_lock(fd: int) -> None:
    # Non-blocking only: the blocking msvcrt mode retries 10 x 1 s internally. Closing the descriptor releases
    # both kinds of lock, also when the holder crashes.
    if os.name == "nt":
        import msvcrt

        os.lseek(fd, 0, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
    else:
        import fcntl

        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)


def _unlock(fd: int) -> None:
    if os.name == "nt":
        import msvcrt

        try:
            os.lseek(fd, 0, os.SEEK_SET)
            msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
        except OSError:
            pass


@contextmanager
def project_lock(state_dir: Path, *, timeout: float | None = None, create: bool = False) -> Iterator[None]:
    """Hold ``<state_dir>/.lock`` exclusively; raise PROJECT_LOCKED after ``timeout`` seconds.

    ``create=False`` never creates ``state_dir``, so a non-project folder never gets a stray lock file.
    """
    state_dir = Path(state_dir)
    resolved = str(state_dir.resolve())
    key = resolved.lower() if os.name == "nt" else resolved
    if _HELD.get(key):
        _HELD[key] += 1
        try:
            yield
        finally:
            _HELD[key] -= 1
        return
    if create:
        state_dir.mkdir(parents=True, exist_ok=True)
    elif not state_dir.is_dir():
        raise LocalProjectError("PROJECT_NOT_INITIALIZED", f"run `topview-3d-cli project init {state_dir.parent}`")
    limit = LOCK_TIMEOUT_SECONDS if timeout is None else timeout
    lock_file = state_dir / LOCK_FILE_NAME
    fd = os.open(lock_file, os.O_RDWR | os.O_CREAT, 0o644)
    try:
        deadline = time.monotonic() + limit
        while True:
            try:
                _try_lock(fd)
                break
            except OSError as exc:
                if time.monotonic() >= deadline:
                    raise LocalProjectError("PROJECT_LOCKED", f"another topview-3d-cli process holds the write lock "
                                            f"on {state_dir}; retry",
                                            details={"lockFile": str(lock_file), "timeoutSeconds": limit}) from exc
                time.sleep(POLL_SECONDS)
        _HELD[key] = 1
        try:
            yield
        finally:
            _HELD.pop(key, None)
            _unlock(fd)
    finally:
        os.close(fd)
