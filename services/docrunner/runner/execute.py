"""Run one allowlisted tool: validate, stage inputs, execute, collect outputs."""
from __future__ import annotations

import json
import os
import re
import secrets
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import threading
import time
from dataclasses import dataclass
from typing import Any

from .paths import PathError, check_job_id, check_name, open_under_root
from .schema import Ctx, InputRef, Invalid, validate
from .tools import TOOLS, Tool

SOFFICE = "/opt/docrunner/bin/soffice"


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


@dataclass(frozen=True)
class Config:
    files_root: str = os.environ.get("FILES_ROOT", "/data/files")
    scratch_root: str = os.environ.get("SCRATCH_ROOT", "/scratch")
    vendor_root: str = os.environ.get(
        "DOCRUNNER_VENDOR_ROOT",
        os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "vendor", "hermes"))
    tmp_root: str = os.environ.get("DOCRUNNER_TMP", "/tmp")
    soffice: str = os.environ.get("DOCRUNNER_SOFFICE", SOFFICE)
    font_dir: str = os.environ.get("DOCRUNNER_FONT_DIR", "/usr/share/fonts/truetype/pretendard")
    max_input_bytes: int = _env_int("DOCRUNNER_MAX_INPUT_BYTES", 100 * 1024 * 1024)
    max_output_bytes: int = _env_int("DOCRUNNER_MAX_OUTPUT_BYTES", 200 * 1024 * 1024)
    max_output_files: int = _env_int("DOCRUNNER_MAX_OUTPUT_FILES", 300)
    max_stream_bytes: int = _env_int("DOCRUNNER_MAX_STREAM_BYTES", 256 * 1024)
    timeout_scale: float = float(os.environ.get("DOCRUNNER_TIMEOUT_SCALE", "1"))


class RunError(Exception):
    def __init__(self, code: str, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


class _Capture(threading.Thread):
    """Drain a pipe, keeping at most `limit` bytes."""

    def __init__(self, stream: Any, limit: int) -> None:
        super().__init__(daemon=True)
        self.stream = stream
        self.limit = limit
        self.buf = bytearray()
        self.truncated = False

    def run(self) -> None:
        while True:
            chunk = self.stream.read(65536)
            if not chunk:
                break
            room = self.limit - len(self.buf)
            if room > 0:
                self.buf += chunk[:room]
            if len(chunk) > max(room, 0):
                self.truncated = True
        self.stream.close()


class Run:
    """Per-call state handed to tool argv builders."""

    def __init__(self, cfg: Config, call_dir: str, inputs: list[str]) -> None:
        self.cfg = cfg
        self.call_dir = call_dir
        self.work = os.path.join(call_dir, "work")
        self.out_dir = os.path.join(call_dir, "out")
        self.staged = inputs
        self.files: list[str] = []          # expected single output files (names)
        self.dirs: list[str] = []           # expected output dirs (names)
        self.soffice = cfg.soffice
        self._convert_dir: str | None = None

    def inp(self, ref: Any) -> str:
        if not isinstance(ref, InputRef):
            raise AssertionError("input field was not validated as a path")
        return self.staged[ref.index]

    def out(self, name: str) -> str:
        self.files.append(name)
        return os.path.join(self.out_dir, name)

    def expect_output(self, name: str) -> None:
        self.files.append(name)

    def outdir(self, name: str) -> str:
        self.dirs.append(name)
        path = os.path.join(self.out_dir, name)
        os.makedirs(path, exist_ok=True)
        return path

    def json_file(self, basename: str, obj: Any) -> str:
        path = os.path.join(self.call_dir, "spec", basename)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(self._materialize(obj), fh, ensure_ascii=False)
        return path

    def _materialize(self, obj: Any) -> Any:
        if isinstance(obj, InputRef):
            return self.staged[obj.index]
        if isinstance(obj, dict):
            return {k: self._materialize(v) for k, v in obj.items()}
        if isinstance(obj, list):
            return [self._materialize(v) for v in obj]
        return obj

    def convert_dir(self) -> str:
        self._convert_dir = os.path.join(self.call_dir, "convert")
        os.makedirs(self._convert_dir, exist_ok=True)
        return self._convert_dir

    def adopt_converted(self, ref: InputRef, fmt: str, name: str) -> None:
        stem = os.path.splitext(os.path.basename(self.inp(ref)))[0]
        produced = os.path.join(self._convert_dir or "", f"{stem}.{fmt}")
        try:
            st = os.lstat(produced)
        except FileNotFoundError:
            raise RunError("TOOL_FAILED", "LibreOffice produced no output", 200) from None
        if not stat.S_ISREG(st.st_mode):
            raise RunError("TOOL_FAILED", "LibreOffice output is not a regular file", 200)
        os.replace(produced, os.path.join(self.out_dir, name))


def _stage_inputs(cfg: Config, ctx: Ctx, call_dir: str) -> list[str]:
    staged = []
    for i, (rel, _exts) in enumerate(ctx.inputs):
        try:
            fd, st = open_under_root(cfg.files_root, rel)
        except PathError as exc:
            code = "INPUT_NOT_FOUND" if "not found" in str(exc) else "PATH_REJECTED"
            raise RunError(code, f"{rel}: {exc}") from None
        with os.fdopen(fd, "rb", closefd=True) as src:
            if st.st_size > cfg.max_input_bytes:
                raise RunError("INPUT_TOO_LARGE", f"{rel}: larger than {cfg.max_input_bytes} bytes")
            dest_dir = os.path.join(call_dir, "in", str(i))
            os.makedirs(dest_dir)
            dest = os.path.join(dest_dir, os.path.basename(rel))
            with open(dest, "xb") as dst:
                copied = 0
                while True:
                    chunk = src.read(1024 * 1024)
                    if not chunk:
                        break
                    copied += len(chunk)
                    if copied > cfg.max_input_bytes:
                        raise RunError("INPUT_TOO_LARGE", f"{rel}: larger than {cfg.max_input_bytes} bytes")
                    dst.write(chunk)
        os.chmod(dest, 0o400)
        staged.append(dest)
    return staged


def _child_env(cfg: Config, call_dir: str) -> dict[str, str]:
    return {
        "PATH": "/opt/docrunner/bin:/usr/local/bin:/usr/bin:/bin",
        "HOME": os.path.join(call_dir, "home"),
        "TMPDIR": os.path.join(call_dir, "tmp"),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "PYTHONIOENCODING": "utf-8",
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONNOUSERSITE": "1",
        "DOCRUNNER_FONT_DIR": cfg.font_dir,
        "SAL_USE_VCLPLUGIN": "svp",
    }


def _execute(argv: list[str], cwd: str, env: dict[str, str], timeout: float,
             cfg: Config) -> tuple[int | None, _Capture, _Capture, float]:
    if os.path.exists("/usr/bin/prlimit"):
        argv = ["/usr/bin/prlimit", f"--fsize={cfg.max_output_bytes}", "--core=0", "--", *argv]
    started = time.monotonic()
    proc = subprocess.Popen(argv, cwd=cwd, env=env, shell=False, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, close_fds=True,
                            start_new_session=True)
    out = _Capture(proc.stdout, cfg.max_stream_bytes)
    err = _Capture(proc.stderr, cfg.max_stream_bytes)
    out.start()
    err.start()
    code: int | None
    try:
        code = proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        code = None
    # Kill the whole session (soffice forks helpers) whether or not it finished.
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass
    if code is None:
        proc.wait()
    out.join(5)
    err.join(5)
    return code, out, err, time.monotonic() - started


class _Scrubber:
    def __init__(self, cfg: Config, call_dir: str, ctx: Ctx, staged: list[str]) -> None:
        pairs: list[tuple[str, str]] = []
        for (rel, _), local in zip(ctx.inputs, staged):
            pairs.append((local, rel))
        pairs += [
            (os.path.join(call_dir, "out") + "/", ""),
            (call_dir + "/", ""),
            (call_dir, ""),
            (cfg.files_root.rstrip("/") + "/", ""),
            (cfg.scratch_root.rstrip("/") + "/", ""),
            (cfg.vendor_root.rstrip("/") + "/", ""),
            (os.path.dirname(os.path.dirname(os.path.abspath(__file__))) + "/", ""),
            (os.path.dirname(os.__file__) + "/", ""),
        ]
        self.pairs = sorted(pairs, key=lambda p: -len(p[0]))

    def __call__(self, text: str) -> str:
        for old, new in self.pairs:
            if old:
                text = text.replace(old, new)
        return re.sub(r"/tmp/dr-[A-Za-z0-9_]+/?", "", text)


# Scratch is shared with the gateway, which joins the docrunner group (gid
# 10001) to read results and delete job dirs: group rwx dirs (setgid so new
# entries keep the group), group rw files, nothing for others.
SHARED_DIR_MODE = 0o2770
SHARED_FILE_MODE = 0o660


def _make_shared_dir(path: str) -> None:
    try:
        os.mkdir(path)
        os.chmod(path, SHARED_DIR_MODE)
    except FileExistsError:
        pass
    if not stat.S_ISDIR(os.lstat(path).st_mode):
        raise RunError("INTERNAL", "scratch path is not a directory", 500)


def _collect(cfg: Config, run: Run, tool: Tool, job_id: str) -> tuple[list[dict], list[str]]:
    job_dir = os.path.join(cfg.scratch_root, job_id)
    _make_shared_dir(job_dir)

    items: list[tuple[str, str]] = []   # (src, relative name in job dir)
    skipped: list[str] = []
    for name in run.files:
        src = os.path.join(run.out_dir, name)
        try:
            sst = os.lstat(src)
        except FileNotFoundError:
            raise RunError("OUTPUT_MISSING", f"tool did not produce {name}", 200) from None
        if not stat.S_ISREG(sst.st_mode):
            raise RunError("OUTPUT_MISSING", f"{name} is not a regular file", 200)
        items.append((src, name))
    for dname in run.dirs:
        dpath = os.path.join(run.out_dir, dname)
        for entry in sorted(os.scandir(dpath), key=lambda e: e.name):
            ok_ext = "*" in tool.output_exts or entry.name.lower().endswith(tool.output_exts)
            try:
                check_name(entry.name)
                valid = ok_ext and entry.is_file(follow_symlinks=False)
            except PathError:
                valid = False
            if valid:
                items.append((entry.path, f"{dname}/{entry.name}"))
            else:
                skipped.append(f"{dname}/{entry.name}"[:200])

    if len(items) > cfg.max_output_files:
        raise RunError("OUTPUT_LIMIT", f"more than {cfg.max_output_files} output files", 200)
    total = sum(os.lstat(src).st_size for src, _ in items)
    if total > cfg.max_output_bytes:
        raise RunError("OUTPUT_LIMIT", f"outputs larger than {cfg.max_output_bytes} bytes", 200)

    results = []
    for src, rel in items:
        dest = os.path.join(job_dir, rel)
        dest_parent = os.path.dirname(dest)
        if dest_parent != job_dir:
            _make_shared_dir(dest_parent)
        try:
            if stat.S_ISDIR(os.lstat(dest).st_mode):
                raise RunError("OUTPUT_LIMIT", f"{rel} exists as a directory in the job dir", 200)
        except FileNotFoundError:
            pass
        tmp = os.path.join(dest_parent, f".tmp-{secrets.token_hex(8)}")
        fd = os.open(src, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            with os.fdopen(fd, "rb") as fsrc, open(tmp, "xb") as fdst:
                shutil.copyfileobj(fsrc, fdst, 1024 * 1024)
            os.chmod(tmp, SHARED_FILE_MODE)
            os.replace(tmp, dest)
        except BaseException:
            try:
                os.unlink(tmp)
            except FileNotFoundError:
                pass
            raise
        results.append({"name": rel, "size": os.lstat(dest).st_size})
    return results, skipped


def run_tool(body: Any, cfg: Config | None = None) -> dict:
    """Execute one /run request body. Raises RunError for request-level errors."""
    cfg = cfg or Config()
    if not isinstance(body, dict):
        raise RunError("INVALID_REQUEST", "body must be a JSON object")
    unknown = sorted(set(body) - {"tool", "args", "jobId"})
    if unknown:
        raise RunError("INVALID_REQUEST", f"unknown keys {unknown}")
    name = body.get("tool")
    if not isinstance(name, str) or name not in TOOLS:
        raise RunError("UNKNOWN_TOOL", "tool is not in the allowlist")
    try:
        job_id = check_job_id(body.get("jobId"))
    except PathError as exc:
        raise RunError("INVALID_REQUEST", str(exc)) from None
    tool = TOOLS[name]
    ctx = Ctx()
    try:
        args = validate(tool.args, body.get("args", {}), "args", ctx)
        if tool.check:
            tool.check(args)
    except Invalid as exc:
        raise RunError("INVALID_ARGS", str(exc)) from None

    os.makedirs(cfg.tmp_root, exist_ok=True)
    call_dir = tempfile.mkdtemp(prefix="dr-", dir=cfg.tmp_root)
    try:
        for sub in ("work", "out", "home", "tmp", "spec"):
            os.makedirs(os.path.join(call_dir, sub))
        staged = _stage_inputs(cfg, ctx, call_dir)
        run = Run(cfg, call_dir, staged)
        try:
            argv = tool.build(args, run)
        except Invalid as exc:
            raise RunError("INVALID_ARGS", str(exc)) from None
        if tool.script is not None:
            script = os.path.join(cfg.vendor_root, tool.script)
            argv = [sys.executable, "-E", "-s", "-B", script, *argv]
        timeout = tool.timeout * cfg.timeout_scale
        code, out, err, elapsed = _execute(argv, run.work, _child_env(cfg, call_dir), timeout, cfg)
        scrub = _Scrubber(cfg, call_dir, ctx, staged)
        stdout = scrub(out.buf.decode("utf-8", "replace"))
        stderr = scrub(err.buf.decode("utf-8", "replace"))
        resp: dict[str, Any] = {
            "ok": False, "tool": name, "exitCode": code, "durationMs": int(elapsed * 1000),
            "stdout": stdout, "stdoutTruncated": out.truncated,
            "stderr": stderr, "stderrTruncated": err.truncated, "outputs": [],
        }
        if not out.truncated and stdout.strip():
            try:
                resp["json"] = json.loads(stdout)
            except ValueError:
                pass
        if code is None:
            resp["error"] = {"code": "TIMEOUT", "message": f"tool exceeded {int(timeout)}s"}
            return resp
        if code != 0:
            last = next((ln for ln in reversed(stderr.strip().splitlines()) if ln.strip()), "")
            resp["error"] = {"code": "TOOL_FAILED",
                             "message": (last or f"exit code {code}")[:500]}
            return resp
        try:
            if tool.post:
                tool.post(args, run)
                if name == "office_convert":
                    resp["json"] = {"ok": True, "output": args["output"], "format": args["format"]}
            resp["outputs"], skipped = _collect(cfg, run, tool, job_id)
            if skipped:
                resp["skippedOutputs"] = skipped
        except RunError as exc:
            if exc.status != 200:
                raise
            resp["error"] = {"code": exc.code, "message": exc.message}
            return resp
        resp["ok"] = True
        return resp
    finally:
        shutil.rmtree(call_dir, ignore_errors=True)
