"""Generate tools.json (machine-readable tool contract) from runner/tools.py.

Usage: python -m runner.dump_tools > tools.json
tests/test_tools_json.py fails when tools.json is out of date.
"""
from __future__ import annotations

import json
import sys

from . import HERMES_COMMIT, VERSION
from .schema import to_json
from .tools import TOOLS

RULES: dict[str, list[str]] = {
    "docx_read": ["outputDir only with mode 'images'"],
    "pptx_read": ["outputDir only with mode 'images'"],
    "pdf_read": ["csvDir only with mode 'tables'"],
    "pdf_meta": [
        "output required for modes set/clear/attach, forbidden otherwise",
        "mode set needs at least one of title/author/subject/keywords; those are forbidden in other modes",
        "attachment required for mode attach, forbidden otherwise",
        "outputDir only with mode extract_attachments",
    ],
    "pdf_stamp": ["exactly one of text | image",
                  "width/height only with image; font/fontSize/color only with text"],
    "docx_edit": [
        "op replace: find, replace required; bodyOnly optional",
        "op set_cell: table, row, col, text required",
        "op insert: index, text required; style optional",
        "op delete: index required",
        "op style: index, style required",
        "op normalize, page_numbers: no extra fields",
        "op toc: index optional (default 0)",
        "fields not listed for the op are rejected",
    ],
    "docx_comments": [
        "op list: only input",
        "op add: output, target, text required; author, initials optional",
        "op delete: output, id required",
    ],
    "docx_revisions": [
        "op list: only input",
        "op accept_all/reject_all: output required",
        "op accept/reject: output, id required",
    ],
    "pptx_edit": [
        "at least one edit field is required",
        "replaceText/swapImage.shapeName/hyperlink.text/set*/appendNotes text must not start "
        "with '-' unless it contains a space (argparse nargs limitation)",
        "order of application: replaceText, chartData, swapImage, duplicateSlide, setBackground, "
        "hyperlink, enableSlideNumber, setFooter, setNotes, appendNotes, removeSlide, moveSlide",
    ],
    "xlsx_edit": ["at least one edit field is required",
                  "hyperlink.url and note.text must not contain '|'",
                  "protect.unlock must not be empty when given"],
    "xlsx_restructure": ["index must be an integer for *_rows; letter or integer for *_cols"],
    "pdf_secure": ["mode encrypt: userPassword required (ownerPassword optional), password forbidden",
                   "mode decrypt: password required, userPassword/ownerPassword forbidden"],
    "office_convert": [
        "output extension must equal .<format>",
        "pdf: from .docx .doc .odt .rtf .xlsx .xls .ods .pptx .ppt .odp",
        "docx: from .doc .odt .rtf .docx; xlsx: from .xls .ods .xlsx; pptx: from .ppt .odp .pptx",
    ],
}

CONVENTIONS = {
    "request": 'POST /run {"tool": string, "args": object, "jobId": "^[A-Za-z0-9_-]{8,64}$"}',
    "inputPath": "x-kind=inputPath: path relative to FILES_ROOT (/data/files), '/'-separated, no leading '/', "
                 "no '', '.', '..' segments, no backslash/NUL/control chars, max 1024 bytes; every component "
                 "must be a real directory/regular file (symlinks rejected). Image 'path' fields inside specs "
                 "follow the same rule.",
    "outputName": "x-kind=outputName: base name (1..128 chars) written to SCRATCH_ROOT/<jobId>/<name>; must not "
                  "start with '.' or '-', end with '.' or ' ', or contain / \\ < > : \" | ? * or control chars. "
                  "Existing files with the same name in the job dir are replaced. outputDir names follow the "
                  "same rule (no extension check) and produce <outputDir>/<file> entries.",
    "unknownKeys": "rejected everywhere (args and nested specs); null is rejected except for cell scalars",
    "timeouts": "60 s per call, 120 s for LibreOffice tools (libreoffice=true)",
    "limits": "input <= 100 MiB each, outputs <= 300 files and 200 MiB total, stdout/stderr <= 256 KiB each",
}


def build() -> dict:
    tools = {}
    for name, t in sorted(TOOLS.items()):
        tools[name] = {
            "summary": t.summary,
            "script": f"vendor/hermes/{t.script}" if t.script else None,
            "risk": t.risk,
            "libreoffice": t.libreoffice,
            "timeoutSec": t.timeout,
            "args": to_json(t.args),
            "rules": RULES.get(name, []),
            "outputs": t.output,
            "stdout": t.stdout,
        }
    return {
        "version": VERSION,
        "hermesCommit": HERMES_COMMIT,
        "conventions": CONVENTIONS,
        "notTools": {
            "docx_validate.py": "not exposed (internal validation helper)",
            "docx_common.py": "shared module",
            "_raster.py": "shared module",
            "_fonts.py": "local shared module (Pretendard registration)",
            "pdf_form_layout.py": "not exposed (layout lint helper)",
        },
        "tools": tools,
    }


def main() -> None:
    json.dump(build(), sys.stdout, ensure_ascii=False, indent=2)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
