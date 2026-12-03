"""docrunner HTTP API (stdlib only).

GET  /health  -> {"ok": true, "version", "hermesCommit", "tools": [...]}   (no auth)
POST /run     -> run one allowlisted tool                                  (Bearer token)
"""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from . import HERMES_COMMIT, VERSION
from .execute import Config, RunError, run_tool
from .tools import TOOLS

MAX_BODY = int(os.environ.get("DOCRUNNER_MAX_BODY_BYTES", 4 * 1024 * 1024))
MIN_TOKEN_LEN = 32

log = logging.getLogger("docrunner")


def load_token(environ: dict[str, str] | None = None) -> str:
    """Token from DOCRUNNER_TOKEN_FILE (preferred) or DOCRUNNER_TOKEN."""
    env = os.environ if environ is None else environ
    token = ""
    path = env.get("DOCRUNNER_TOKEN_FILE")
    if path:
        with open(path, encoding="utf-8") as fh:
            token = fh.read().strip()
    elif env.get("DOCRUNNER_TOKEN"):
        token = env["DOCRUNNER_TOKEN"].strip()
    if len(token) < MIN_TOKEN_LEN:
        raise SystemExit(f"docrunner: DOCRUNNER_TOKEN_FILE or DOCRUNNER_TOKEN must hold a token "
                         f"of at least {MIN_TOKEN_LEN} characters; refusing to start")
    return token


def token_matches(header: str | None, expected_digest: bytes) -> bool:
    """Constant-time check of an 'Authorization: Bearer <token>' header.

    Both sides are hashed first so the comparison length never depends on
    the secret, then compared with hmac.compare_digest.
    """
    if not header or not header.startswith("Bearer "):
        presented = b""
    else:
        presented = header[len("Bearer "):].strip().encode("utf-8", "replace")
    return hmac.compare_digest(hashlib.sha256(presented).digest(), expected_digest)


class App:
    def __init__(self, token: str, cfg: Config | None = None, max_concurrency: int = 2) -> None:
        self.token_digest = hashlib.sha256(token.encode("utf-8")).digest()
        self.cfg = cfg or Config()
        self.slots = threading.BoundedSemaphore(max_concurrency)


def make_handler(app: App) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        server_version = "docrunner"
        sys_version = ""
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:  # silence default access log
            return

        def _send(self, status: int, payload: dict) -> None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(data)

        def _error(self, status: int, code: str, message: str) -> None:
            self._send(status, {"ok": False, "error": {"code": code, "message": message}})

        def do_GET(self) -> None:
            if self.path.split("?", 1)[0] == "/health":
                self._send(200, {"ok": True, "version": VERSION, "hermesCommit": HERMES_COMMIT,
                                 "tools": sorted(TOOLS)})
            else:
                self._error(404, "NOT_FOUND", "not found")

        def do_POST(self) -> None:
            if self.path.split("?", 1)[0] != "/run":
                self.close_connection = True
                self._error(404, "NOT_FOUND", "not found")
                return
            if not token_matches(self.headers.get("Authorization"), app.token_digest):
                self.close_connection = True
                self._error(401, "UNAUTHORIZED", "missing or invalid bearer token")
                return
            try:
                length = int(self.headers.get("Content-Length", ""))
            except ValueError:
                self.close_connection = True
                self._error(411, "INVALID_REQUEST", "Content-Length required")
                return
            if length < 0 or length > MAX_BODY:
                self.close_connection = True
                self._error(413, "PAYLOAD_TOO_LARGE", f"body larger than {MAX_BODY} bytes")
                return
            raw = self.rfile.read(length)
            try:
                body = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, ValueError):
                self._error(400, "BAD_JSON", "body is not valid UTF-8 JSON")
                return
            if not app.slots.acquire(blocking=False):
                self._error(503, "BUSY", "runner is busy; retry later")
                return
            tool = body.get("tool") if isinstance(body, dict) else None
            job = body.get("jobId") if isinstance(body, dict) else None
            try:
                resp = run_tool(body, app.cfg)
                log.info("run tool=%s job=%s ok=%s exit=%s ms=%s", tool, job, resp["ok"],
                         resp.get("exitCode"), resp.get("durationMs"))
                self._send(200, resp)
            except RunError as exc:
                log.info("run tool=%s job=%s rejected code=%s", tool, job, exc.code)
                self._error(exc.status, exc.code, exc.message)
            except Exception:  # noqa: BLE001 - never leak internals to the client
                log.exception("run tool=%s job=%s internal error", tool, job)
                self._error(500, "INTERNAL", "internal error")
            finally:
                app.slots.release()

        def do_PUT(self) -> None:
            self.close_connection = True
            self._error(405, "METHOD_NOT_ALLOWED", "method not allowed")

        do_DELETE = do_PUT
        do_PATCH = do_PUT

    return Handler


def wait_for_token_file(timeout: float) -> None:
    """The gateway creates the token file on its first start; wait for it."""
    path = os.environ.get("DOCRUNNER_TOKEN_FILE")
    if not path:
        return
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            if os.path.getsize(path) > 0:
                return
        except OSError:
            pass
        time.sleep(1)


def main() -> None:
    logging.basicConfig(level=logging.INFO, stream=sys.stderr,
                        format="%(asctime)s %(levelname)s %(name)s %(message)s")
    wait_for_token_file(float(os.environ.get("DOCRUNNER_TOKEN_WAIT_SECONDS", "120")))
    try:
        token = load_token()
    except OSError as exc:
        raise SystemExit(f"docrunner: cannot read DOCRUNNER_TOKEN_FILE ({exc.strerror}); refusing to start")
    # Drop the token from our environment so children can never inherit it
    # (children already get a minimal explicit env).
    os.environ.pop("DOCRUNNER_TOKEN", None)
    cfg = Config()
    for root in (cfg.files_root, cfg.scratch_root):
        if not os.path.isdir(root):
            log.warning("directory %s does not exist", root)
    app = App(token, cfg, int(os.environ.get("DOCRUNNER_MAX_CONCURRENCY", "2")))
    host = os.environ.get("DOCRUNNER_HOST", "0.0.0.0")
    port = int(os.environ.get("DOCRUNNER_PORT", "8080"))
    server = ThreadingHTTPServer((host, port), make_handler(app))
    server.daemon_threads = True
    log.info("docrunner %s listening on %s:%d (%d tools)", VERSION, host, port, len(TOOLS))
    server.serve_forever()


if __name__ == "__main__":
    main()
