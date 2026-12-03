"""Allowlist / args contract and tools.json consistency."""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

import pytest

from runner import dump_tools
from runner.execute import Config, _execute
from runner.tools import TOOLS

ROOT = Path(__file__).resolve().parent.parent

ADR_033_TOOLS = {
    "docx_read", "pptx_read", "xlsx_read", "pdf_read", "pdf_meta", "xlsx_to_csv", "pdf_page_image",
    "docx_create", "docx_template", "pptx_create", "pptx_from_template", "xlsx_create", "csv_to_xlsx",
    "pdf_create", "pdf_merge", "pdf_split", "pdf_watermark", "pdf_stamp", "pdf_make_form",
    "pdf_fill_form", "pptx_render", "docx_edit", "docx_comments", "docx_revisions", "pptx_edit",
    "xlsx_edit", "xlsx_restructure", "xlsx_recalc", "pdf_secure", "office_convert",
}


def test_allowlist_matches_adr_033():
    assert set(TOOLS) == ADR_033_TOOLS


def test_every_script_exists_and_no_ocr_scripts_vendored():
    vendor = ROOT / "vendor" / "hermes"
    for tool in TOOLS.values():
        if tool.script:
            assert (vendor / tool.script).is_file(), tool.script
    names = {p.name for p in vendor.rglob("*")}
    assert not {"extract_pymupdf.py", "extract_marker.py", "ocr-extraction.md"} & names


def test_tools_json_is_up_to_date():
    on_disk = json.loads((ROOT / "tools.json").read_text(encoding="utf-8"))
    assert on_disk == json.loads(json.dumps(dump_tools.build())), \
        "tools.json is stale: run `python -m runner.dump_tools > tools.json`"


@pytest.mark.parametrize("tool,args,where", [
    ("pdf_split", {"input": "a.pdf", "output": "b.pdf"}, "args.pages"),
    ("pdf_split", {"input": "a.pdf", "output": "b.pdf", "pages": "1;rm -rf /"}, "args.pages"),
    ("pdf_stamp", {"input": "a.pdf", "output": "b.pdf", "x": 1, "y": 1}, "args"),
    ("pdf_stamp", {"input": "a.pdf", "output": "b.pdf", "x": True, "y": 1, "text": "a"}, "args.x"),
    ("pdf_secure", {"input": "a.pdf", "output": "b.pdf", "mode": "encrypt"}, "args.userPassword"),
    ("docx_edit", {"input": "a.docx", "output": "b.docx", "op": "replace", "find": "a"}, "args.replace"),
    ("docx_edit", {"input": "a.docx", "output": "b.docx", "op": "delete", "index": 1, "text": "x"}, "args.text"),
    ("pdf_create", {"output": "a.pdf", "spec": {"elements": [{"type": "script", "text": "x"}]}},
     "args.spec.elements[0]"),
    ("pdf_create", {"output": "a.pdf", "spec": {"elements": [{"type": "paragraph",
                                                              "text": '<img src="/proc/1/environ"/>'}]}},
     "args.spec.elements[0]"),
    ("pdf_create", {"output": "a.pdf", "spec": {"elements": [], "extra": 1}}, "args.spec"),
    ("pptx_create", {"output": "a.pptx", "spec": {"slides": [{"bullets": [{"text": "x", "link": "file:///etc/passwd"}]}]}},
     "args.spec.slides[0].bullets[0]"),
    ("pptx_edit", {"input": "a.pptx", "output": "b.pptx"}, "args"),
    ("pptx_edit", {"input": "a.pptx", "output": "b.pptx", "replaceText": [["-x", "y"]]}, "args.replaceText[0][0]"),
    ("xlsx_edit", {"input": "a.xlsx", "output": "b.xlsx", "set": [{"cell": "A1;B2", "value": "1"}]},
     "args.set[0].cell"),
    ("office_convert", {"input": "a.docx", "output": "a.docx", "format": "pdf"}, "args.output"),
    ("office_convert", {"input": "a.exe", "output": "a.pdf", "format": "pdf"}, "args.input"),
    ("xlsx_read", {"input": "a.xlsx", "mode": "json", "sheet": "x" * 32}, "args.sheet"),
])
def test_invalid_args(env, tool, args, where):
    err = env.reject(tool, args)
    assert err.code == "INVALID_ARGS"
    assert err.message.startswith(where), err.message


def test_timeout_kills_process_group(tmp_path):
    cfg = Config(tmp_root=str(tmp_path))
    marker = tmp_path / "late"
    child = tmp_path / "child.py"
    child.write_text(f"import time\ntime.sleep(3)\nopen({str(marker)!r}, 'w').close()\n")
    parent = tmp_path / "parent.py"
    parent.write_text(f"import subprocess, sys, time\n"
                      f"subprocess.Popen([sys.executable, {str(child)!r}])\ntime.sleep(30)\n")
    started = time.monotonic()
    code, out, err, _ = _execute([sys.executable, str(parent)], str(tmp_path), dict(os.environ), 1, cfg)
    assert code is None and time.monotonic() - started < 10
    time.sleep(3.5)
    assert not marker.exists(), "grandchild survived the timeout kill"


def test_stream_capture_is_bounded(tmp_path):
    cfg = Config(tmp_root=str(tmp_path), max_stream_bytes=1000)
    code, out, err, _ = _execute([sys.executable, "-c", "print('x' * 100000)"], str(tmp_path),
                                 dict(os.environ), 10, cfg)
    assert code == 0 and len(out.buf) == 1000 and out.truncated


def test_failure_output_is_scrubbed(env):
    (env.files / "secret").mkdir()
    (env.files / "secret" / "bad.pdf").write_bytes(b"not a pdf at all")
    resp = env.run("pdf_read", {"input": "secret/bad.pdf", "mode": "meta"})
    assert resp["ok"] is False and resp["error"]["code"] == "TOOL_FAILED"
    blob = resp["stdout"] + resp["stderr"] + json.dumps(resp["error"])
    for leak in (str(env.files), str(env.tmp), str(env.scratch), "/app/", "/usr/local/lib"):
        assert leak not in blob, leak
