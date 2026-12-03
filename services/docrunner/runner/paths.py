"""Path checks: input paths under FILES_ROOT, output names, job IDs.

Defence in depth: the gateway already normalises and validates file paths
(T2.1); everything is checked again here and opened without following
symlinks.
"""
from __future__ import annotations

import os
import re
import stat

JOB_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
# Characters that are invalid or dangerous on Windows/Samba clients too.
_BAD_NAME_CHARS = re.compile(r'[\x00-\x1f\x7f/\\<>:"|?*]')


class PathError(ValueError):
    pass


def check_job_id(job_id: object) -> str:
    if not isinstance(job_id, str) or not JOB_ID_RE.fullmatch(job_id):
        raise PathError("jobId must match ^[A-Za-z0-9_-]{8,64}$")
    return job_id


def check_rel_path(rel: str) -> list[str]:
    """Syntax check of a FILES_ROOT-relative path; returns its components."""
    if not isinstance(rel, str) or not rel:
        raise PathError("path must be a non-empty string")
    if len(rel.encode("utf-8", "surrogatepass")) > 1024:
        raise PathError("path too long")
    if "\x00" in rel:
        raise PathError("path must not contain NUL")
    if "\\" in rel:
        raise PathError("path must not contain backslashes")
    if rel.startswith("/"):
        raise PathError("path must be relative")
    if re.search(r"[\x00-\x1f\x7f]", rel):
        raise PathError("path must not contain control characters")
    parts = rel.split("/")
    for part in parts:
        if part in ("", ".", ".."):
            raise PathError("path must not contain empty, '.' or '..' segments")
        if len(part.encode("utf-8", "surrogatepass")) > 255:
            raise PathError("path segment too long")
    return parts


def check_name(name: str, exts: tuple[str, ...] = ()) -> str:
    """Output file name (or output dir name when exts is empty): basename only."""
    if not isinstance(name, str) or not 1 <= len(name) <= 128:
        raise PathError("name must be 1..128 characters")
    if name in (".", "..") or name.startswith((".", "-")) or name.endswith((" ", ".")):
        raise PathError("name must not start with '.' or '-' or end with ' ' or '.'")
    if _BAD_NAME_CHARS.search(name):
        raise PathError('name must not contain / \\ < > : " | ? * or control characters')
    if exts and not name.lower().endswith(exts):
        raise PathError(f"extension must be one of {list(exts)}")
    return name


def open_under_root(root: str, rel: str) -> tuple[int, os.stat_result]:
    """Open root/rel read-only without following any symlink.

    Every component is checked with lstat (no symlinks) and opened relative to
    its parent directory fd with O_NOFOLLOW, so a component swapped for a
    symlink after the check still cannot be followed. Returns (fd, stat).
    """
    parts = check_rel_path(rel)
    root_real = os.path.realpath(root)
    dir_fd = os.open(root_real, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        for i, part in enumerate(parts):
            last = i == len(parts) - 1
            try:
                st = os.lstat(part, dir_fd=dir_fd)
            except FileNotFoundError:
                raise PathError("input file not found") from None
            if stat.S_ISLNK(st.st_mode):
                raise PathError("symbolic links are not allowed in input paths")
            if last:
                if not stat.S_ISREG(st.st_mode):
                    raise PathError("input is not a regular file")
                flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC
            else:
                if not stat.S_ISDIR(st.st_mode):
                    raise PathError("input file not found")
                flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
            try:
                fd = os.open(part, flags, dir_fd=dir_fd)
            except OSError:
                raise PathError("input file could not be opened (symlink or permission)") from None
            os.close(dir_fd)
            dir_fd = fd
        fst = os.fstat(dir_fd)
        if not stat.S_ISREG(fst.st_mode):
            raise PathError("input is not a regular file")
        # Belt and braces: the resolved path must still be under the root.
        resolved = os.path.realpath(os.path.join(root_real, *parts))
        if os.path.commonpath([resolved, root_real]) != root_real:
            raise PathError("path escapes the files root")
        fd, dir_fd = dir_fd, -1
        return fd, fst
    finally:
        if dir_fd >= 0:
            os.close(dir_fd)
