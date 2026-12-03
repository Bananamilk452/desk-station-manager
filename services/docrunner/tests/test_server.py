"""HTTP API: auth (constant-time), allowlist, request validation."""
from __future__ import annotations

import hashlib
import http.client
import json
import threading
from http.server import ThreadingHTTPServer

import pytest

from runner import server as srv
from runner.tools import TOOLS

TOKEN = "t" * 20 + "0123456789abcdef"


@pytest.fixture
def api(env):
    app = srv.App(TOKEN, env.cfg)
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), srv.make_handler(app))
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()

    def call(method, path, body=None, token=TOKEN, raw=None):
        conn = http.client.HTTPConnection("127.0.0.1", httpd.server_address[1], timeout=60)
        headers = {"Content-Type": "application/json"}
        if token is not None:
            headers["Authorization"] = f"Bearer {token}"
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        conn.request(method, path, body=data, headers=headers)
        resp = conn.getresponse()
        payload = json.loads(resp.read())
        conn.close()
        return resp.status, payload

    yield call
    httpd.shutdown()
    httpd.server_close()


def test_health_no_auth(api):
    status, body = api("GET", "/health", token=None)
    assert status == 200
    assert body["ok"] is True and body["tools"] == sorted(TOOLS)
    assert len(body["hermesCommit"]) == 40


def test_run_requires_auth(api):
    req = {"tool": "pdf_read", "args": {"input": "a.pdf"}, "jobId": "job000001"}
    assert api("POST", "/run", req, token=None)[0] == 401
    assert api("POST", "/run", req, token="wrong" * 10)[0] == 401
    assert api("POST", "/run", req, token=TOKEN[:-1])[0] == 401
    assert api("POST", "/run", req, token=TOKEN + "x")[0] == 401
    status, body = api("POST", "/run", req, token=None)
    assert body == {"ok": False, "error": {"code": "UNAUTHORIZED", "message": "missing or invalid bearer token"}}


def test_auth_uses_compare_digest(monkeypatch):
    calls = []
    real = srv.hmac.compare_digest

    def spy(a, b):
        calls.append((a, b))
        return real(a, b)

    monkeypatch.setattr(srv.hmac, "compare_digest", spy)
    digest = hashlib.sha256(TOKEN.encode()).digest()
    assert srv.token_matches(f"Bearer {TOKEN}", digest) is True
    assert srv.token_matches("Bearer nope", digest) is False
    assert srv.token_matches(None, digest) is False
    assert srv.token_matches(f"Basic {TOKEN}", digest) is False
    assert len(calls) == 4
    # fixed-length digests are compared, never the raw secret
    assert all(len(a) == len(b) == 32 for a, b in calls)


def test_refuses_to_start_without_token(tmp_path):
    with pytest.raises(SystemExit):
        srv.load_token({})
    with pytest.raises(SystemExit):
        srv.load_token({"DOCRUNNER_TOKEN": "short"})
    f = tmp_path / "tok"
    f.write_text(TOKEN + "\n")
    assert srv.load_token({"DOCRUNNER_TOKEN_FILE": str(f), "DOCRUNNER_TOKEN": "ignored"}) == TOKEN
    assert srv.load_token({"DOCRUNNER_TOKEN": TOKEN}) == TOKEN


def test_unknown_tool_rejected(api):
    for tool in ["terminal", "../pdf_read", "pdf_read.py", "extract_pymupdf", "docx_validate", "", 7]:
        status, body = api("POST", "/run", {"tool": tool, "args": {}, "jobId": "job000001"})
        assert status == 400 and body["error"]["code"] == "UNKNOWN_TOOL", tool


def test_unknown_args_and_body_keys_rejected(api, env):
    (env.files / "a.pdf").write_bytes(b"%PDF-1.4")
    status, body = api("POST", "/run", {"tool": "pdf_read", "args": {"input": "a.pdf", "x": 1},
                                        "jobId": "job000001"})
    assert status == 400 and body["error"]["code"] == "INVALID_ARGS"
    status, body = api("POST", "/run", {"tool": "pdf_read", "args": {"input": "a.pdf"},
                                        "jobId": "job000001", "argv": ["--evil"]})
    assert status == 400 and body["error"]["code"] == "INVALID_REQUEST"


def test_bad_json_and_routes(api):
    assert api("POST", "/run", raw=b"{not json")[1]["error"]["code"] == "BAD_JSON"
    assert api("GET", "/run")[0] == 404
    assert api("POST", "/health", {})[0] == 404
    assert api("DELETE", "/run")[0] == 405


def test_run_via_http(api):
    status, body = api("POST", "/run", {"tool": "pdf_create", "jobId": "httpjob01", "args": {
        "output": "h.pdf", "spec": {"elements": [{"type": "paragraph", "text": "안녕"}]}}})
    assert status == 200 and body["ok"] is True, body
    assert body["outputs"][0]["name"] == "h.pdf"
    assert body["json"] == {"output": "h.pdf", "elements": 1}
