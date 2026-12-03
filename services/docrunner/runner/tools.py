"""Allowlisted tools: script path, args schema, and argv builder.

Every value reaches the scripts as a separate argv element (no shell).
String options are passed as ``--opt=value`` so values starting with '-'
cannot be mistaken for flags. Input files are staged copies (never the
files under FILES_ROOT), outputs go to the per-call work dir and are moved
to SCRATCH_ROOT/<jobId>/ by the executor.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Callable

from . import specs
from .schema import (Arr, Bool, Enum, Int, Invalid, Name, Num, Obj, PageSpec, Path,
                     Scalar, Str, Union, Url)
from .schema import Map as MapS

MS = "microsoft-office/scripts/"
PDF = "pdf/scripts/"

DOCX = (".docx",)
PPTX = (".pptx",)
XLSX = (".xlsx",)
PDFX = (".pdf",)
CSV = (".csv",)
IMAGES = specs.IMAGE_EXTS

PASSWORD = Str(max=256, min=1, desc="PDF password; never logged or echoed")
SHEET = Str(max=31, min=1, desc="sheet name (default: active sheet)")
DIR_NAME = Name(desc="output sub-directory name inside the job dir")
PREFIX = Str(max=40, min=1, pattern=r"^[A-Za-z0-9_-]+$")
ENCODING = Enum("utf-8", "utf-8-sig", "cp949", "euc-kr", "cp1252", "latin-1")
DELIMITER = Enum(",", ";", "\t", "|")

LO_TIMEOUT = 120
DEFAULT_TIMEOUT = 60


@dataclass(frozen=True)
class Tool:
    name: str
    script: str | None            # path under vendor/hermes, None for built-ins
    args: dict                    # schema.Obj
    build: Callable[[dict, Any], list[str]]
    risk: str                     # read | write | write-or-destructive
    summary: str
    stdout: str
    output: str                   # description of produced files
    libreoffice: bool = False
    check: Callable[[dict], None] | None = None
    post: Callable[[dict, Any], None] | None = None
    timeout: int = DEFAULT_TIMEOUT
    output_exts: tuple[str, ...] = field(default=())

    def __post_init__(self) -> None:
        object.__setattr__(self, "timeout", LO_TIMEOUT if self.libreoffice else self.timeout)


def _need(a: dict, *keys: str, when: str) -> None:
    for k in keys:
        if k not in a:
            raise Invalid(f"args.{k}", f"is required when {when}")


def _forbid(a: dict, *keys: str, when: str) -> None:
    for k in keys:
        if k in a:
            raise Invalid(f"args.{k}", f"is not allowed when {when}")


_NEG_NUM = re.compile(r"^-\d+$|^-\d*\.\d+$")


def _argparse_safe(a: dict, path: str, value: str) -> None:
    """For nargs>1 options argparse treats '-xyz' (no space) as a flag."""
    if value.startswith("-") and " " not in value and not _NEG_NUM.match(value):
        raise Invalid(path, "must not start with '-' (argparse limitation); add a space or rephrase")


def _opt(argv: list[str], flag: str, value: Any) -> None:
    if value is not None:
        argv.append(f"{flag}={value}")


def _flag(argv: list[str], flag: str, on: Any) -> None:
    if on:
        argv.append(flag)


# --- read tools ---------------------------------------------------------------

def _docx_read(a: dict, r: Any) -> list[str]:
    mode = a.get("mode", "text")
    argv = [r.inp(a["input"])]
    if mode == "images":
        argv.append(f"--images={r.outdir(a.get('outputDir', 'images'))}")
    else:
        argv.append(f"--{mode}")
    return argv


def _docx_read_check(a: dict) -> None:
    if a.get("mode", "text") != "images":
        _forbid(a, "outputDir", when="mode is not 'images'")


def _pptx_read(a: dict, r: Any) -> list[str]:
    mode = a.get("mode", "outline")
    argv = [r.inp(a["input"])]
    if mode == "images":
        argv.append(f"--images={r.outdir(a.get('outputDir', 'images'))}")
    else:
        argv.append(f"--{mode}")
    return argv


def _pptx_read_check(a: dict) -> None:
    if a.get("mode", "outline") != "images":
        _forbid(a, "outputDir", when="mode is not 'images'")


def _xlsx_read(a: dict, r: Any) -> list[str]:
    argv = [r.inp(a["input"]), f"--{a.get('mode', 'sheets')}"]
    _opt(argv, "--sheet", a.get("sheet"))
    _flag(argv, "--data-only", a.get("dataOnly"))
    return argv


def _pdf_read(a: dict, r: Any) -> list[str]:
    mode = a.get("mode", "text")
    argv = [r.inp(a["input"]), f"--{mode}"]
    if "csvDir" in a:
        argv.append(f"--csv-dir={r.outdir(a['csvDir'])}")
    _opt(argv, "--password", a.get("password"))
    return argv


def _pdf_read_check(a: dict) -> None:
    if a.get("mode", "text") != "tables":
        _forbid(a, "csvDir", when="mode is not 'tables'")


PDF_META_MODES = ("list_attachments", "extract_attachments", "set", "clear", "attach")


def _pdf_meta(a: dict, r: Any) -> list[str]:
    mode = a["mode"]
    argv = [r.inp(a["input"])]
    if mode == "list_attachments":
        argv.append("--list-attachments")
    elif mode == "extract_attachments":
        argv.append(f"--extract-attachments={r.outdir(a.get('outputDir', 'attachments'))}")
    elif mode == "set":
        argv.append("--set-meta")
        for k in ("title", "author", "subject", "keywords"):
            _opt(argv, f"--{k}", a.get(k))
    elif mode == "clear":
        argv.append("--clear-meta")
    else:
        argv.append(f"--attach={r.inp(a['attachment'])}")
    if mode in ("set", "clear", "attach"):
        argv.append(f"--output={r.out(a['output'])}")
    _opt(argv, "--password", a.get("password"))
    return argv


def _pdf_meta_check(a: dict) -> None:
    mode = a["mode"]
    meta = ("title", "author", "subject", "keywords")
    if mode in ("set", "clear", "attach"):
        _need(a, "output", when=f"mode is '{mode}'")
    else:
        _forbid(a, "output", when=f"mode is '{mode}'")
    if mode == "set":
        if not any(k in a for k in meta):
            raise Invalid("args", "mode 'set' needs at least one of title/author/subject/keywords")
    else:
        _forbid(a, *meta, when=f"mode is '{mode}'")
    if mode == "attach":
        _need(a, "attachment", when="mode is 'attach'")
    else:
        _forbid(a, "attachment", when=f"mode is '{mode}'")
    if mode != "extract_attachments":
        _forbid(a, "outputDir", when=f"mode is '{mode}'")


def _xlsx_to_csv(a: dict, r: Any) -> list[str]:
    argv = [r.inp(a["input"]), r.out(a["output"])]
    _opt(argv, "--sheet", a.get("sheet"))
    _opt(argv, "--encoding", a.get("encoding"))
    _opt(argv, "--delimiter", a.get("delimiter"))
    _flag(argv, "--data-only", a.get("dataOnly"))
    return argv


def _pdf_page_image(a: dict, r: Any) -> list[str]:
    argv = [r.inp(a["input"]), f"--out-dir={r.outdir(a.get('outputDir', 'pages'))}"]
    _opt(argv, "--pages", a.get("pages"))
    _opt(argv, "--dpi", a.get("dpi"))
    _opt(argv, "--prefix", a.get("prefix"))
    _opt(argv, "--password", a.get("password"))
    return argv


# --- create tools ---------------------------------------------------------------

def _docx_create(a: dict, r: Any) -> list[str]:
    return [r.json_file("spec.json", a["spec"]), r.out(a["output"])]


def _docx_template(a: dict, r: Any) -> list[str]:
    argv = [r.inp(a["input"]), r.json_file("values.json", a["values"]), r.out(a["output"])]
    _flag(argv, "--strict", a.get("strict"))
    return argv


def _pptx_create(a: dict, r: Any) -> list[str]:
    return [r.json_file("spec.json", a["spec"]), r.out(a["output"])]


def _pptx_from_template(a: dict, r: Any) -> list[str]:
    argv = [r.inp(a["input"]), r.out(a["output"])]
    if "values" in a:
        argv.append(f"--values={r.json_file('values.json', a['values'])}")
    if "addSlides" in a:
        argv.append(f"--add-slides={r.json_file('slides.json', a['addSlides'])}")
    return argv


def _xlsx_create(a: dict, r: Any) -> list[str]:
    return [r.json_file("spec.json", a["spec"]), r.out(a["output"])]


def _csv_to_xlsx(a: dict, r: Any) -> list[str]:
    argv = [r.inp(a["input"]), r.out(a["output"])]
    _opt(argv, "--sheet-name", a.get("sheetName"))
    _opt(argv, "--encoding", a.get("encoding"))
    _opt(argv, "--delimiter", a.get("delimiter"))
    _flag(argv, "--no-infer", a.get("noInfer"))
    _flag(argv, "--plain", a.get("plain"))
    return argv


def _pdf_create(a: dict, r: Any) -> list[str]:
    return [r.json_file("spec.json", a["spec"]), f"--output={r.out(a['output'])}"]


def _pdf_merge(a: dict, r: Any) -> list[str]:
    argv = [r.inp(p) for p in a["inputs"]]
    argv.append(f"--output={r.out(a['output'])}")
    _flag(argv, "--bookmarks", a.get("bookmarks"))
    return argv


def _pdf_split(a: dict, r: Any) -> list[str]:
    argv = [r.inp(a["input"]), f"--pages={a['pages']}", f"--output={r.out(a['output'])}"]
    _opt(argv, "--rotate", a.get("rotate"))
    _flag(argv, "--compress", a.get("compress"))
    _opt(argv, "--password", a.get("password"))
    return argv


def _pdf_watermark(a: dict, r: Any) -> list[str]:
    argv = [r.inp(a["input"]), f"--stamp={r.inp(a['stamp'])}", f"--output={r.out(a['output'])}"]
    _flag(argv, "--under", a.get("under"))
    _opt(argv, "--password", a.get("password"))
    return argv


STAMP_FONTS = ("Pretendard", "Pretendard-Bold", "Helvetica", "Helvetica-Bold",
               "Times-Roman", "Times-Bold", "Courier", "Courier-Bold")


def _pdf_stamp(a: dict, r: Any) -> list[str]:
    argv = [r.inp(a["input"]), f"--output={r.out(a['output'])}"]
    if "text" in a:
        argv.append(f"--text={a['text']}")
    else:
        argv.append(f"--image={r.inp(a['image'])}")
    argv += [f"--x={a['x']}", f"--y={a['y']}"]
    _opt(argv, "--pages", a.get("pages"))
    _opt(argv, "--font", a.get("font"))
    _opt(argv, "--font-size", a.get("fontSize"))
    _opt(argv, "--color", a.get("color"))
    _opt(argv, "--rotation", a.get("rotation"))
    _opt(argv, "--opacity", a.get("opacity"))
    _opt(argv, "--width", a.get("width"))
    _opt(argv, "--height", a.get("height"))
    _flag(argv, "--under", a.get("under"))
    _opt(argv, "--password", a.get("password"))
    return argv


def _pdf_stamp_check(a: dict) -> None:
    if ("text" in a) == ("image" in a):
        raise Invalid("args", "exactly one of 'text' or 'image' is required")
    if "text" in a:
        _forbid(a, "width", "height", when="stamping text")
    else:
        _forbid(a, "font", "fontSize", "color", when="stamping an image")


def _pdf_make_form(a: dict, r: Any) -> list[str]:
    return [r.json_file("spec.json", a["spec"]), f"--output={r.out(a['output'])}"]


def _pdf_fill_form(a: dict, r: Any) -> list[str]:
    argv = [r.inp(a["input"]), f"--fields-json={r.json_file('fields.json', a['fields'])}",
            f"--output={r.out(a['output'])}"]
    _flag(argv, "--flatten", a.get("flatten"))
    _opt(argv, "--password", a.get("password"))
    return argv


def _pptx_render(a: dict, r: Any) -> list[str]:
    argv = [r.inp(a["input"]), f"--outdir={r.outdir(a.get('outputDir', 'slides'))}"]
    _opt(argv, "--prefix", a.get("prefix"))
    _opt(argv, "--dpi", a.get("dpi"))
    return argv


# --- edit tools -----------------------------------------------------------------

DOCX_EDIT_OPS = {
    "replace": (("find", "replace"), ("bodyOnly",)),
    "set_cell": (("table", "row", "col", "text"), ()),
    "insert": (("index", "text"), ("style",)),
    "delete": (("index",), ()),
    "style": (("index", "style"), ()),
    "normalize": ((), ()),
    "toc": ((), ("index",)),
    "page_numbers": ((), ()),
}
_DOCX_EDIT_FIELDS = ("find", "replace", "bodyOnly", "table", "row", "col", "text", "index", "style")


def _docx_edit_check(a: dict) -> None:
    req, opt = DOCX_EDIT_OPS[a["op"]]
    _need(a, *req, when=f"op is '{a['op']}'")
    _forbid(a, *[f for f in _DOCX_EDIT_FIELDS if f not in req and f not in opt],
            when=f"op is '{a['op']}'")


def _docx_edit(a: dict, r: Any) -> list[str]:
    op = a["op"]
    argv = [op.replace("_", "-"), r.inp(a["input"]), f"--output={r.out(a['output'])}"]
    for key, flag in (("find", "--find"), ("replace", "--replace"), ("table", "--table"),
                      ("row", "--row"), ("col", "--col"), ("text", "--text"),
                      ("index", "--index"), ("style", "--style")):
        _opt(argv, flag, a.get(key))
    _flag(argv, "--body-only", a.get("bodyOnly"))
    return argv


def _docx_comments_check(a: dict) -> None:
    op = a["op"]
    if op == "list":
        _forbid(a, "output", "target", "text", "author", "initials", "id", when="op is 'list'")
    elif op == "add":
        _need(a, "output", "target", "text", when="op is 'add'")
        _forbid(a, "id", when="op is 'add'")
    else:
        _need(a, "output", "id", when="op is 'delete'")
        _forbid(a, "target", "text", "author", "initials", when="op is 'delete'")


def _docx_comments(a: dict, r: Any) -> list[str]:
    argv = [a["op"], r.inp(a["input"])]
    if "output" in a:
        argv.append(f"--output={r.out(a['output'])}")
    for key in ("target", "text", "author", "initials", "id"):
        _opt(argv, f"--{key}", a.get(key))
    return argv


def _docx_revisions_check(a: dict) -> None:
    op = a["op"]
    if op == "list":
        _forbid(a, "output", "id", when="op is 'list'")
    else:
        _need(a, "output", when=f"op is '{op}'")
        if op in ("accept", "reject"):
            _need(a, "id", when=f"op is '{op}'")
        else:
            _forbid(a, "id", when=f"op is '{op}'")


def _docx_revisions(a: dict, r: Any) -> list[str]:
    argv = [a["op"].replace("_", "-"), r.inp(a["input"])]
    if "output" in a:
        argv.append(f"--output={r.out(a['output'])}")
    _opt(argv, "--id", a.get("id"))
    return argv


_SLIDE = Int(0, 10_000, desc="0-based slide index")
_PPTX_OPS = ("replaceText", "chartData", "swapImage", "removeSlide", "moveSlide",
             "duplicateSlide", "setBackground", "hyperlink", "enableSlideNumber",
             "setFooter", "setNotes", "appendNotes")


def _pptx_edit_check(a: dict) -> None:
    if not any(k in a for k in _PPTX_OPS):
        raise Invalid("args", f"at least one edit is required: {list(_PPTX_OPS)}")
    for i, pair in enumerate(a.get("replaceText", [])):
        for j, val in enumerate(pair):
            _argparse_safe(a, f"args.replaceText[{i}][{j}]", val)
    if "swapImage" in a:
        _argparse_safe(a, "args.swapImage.shapeName", a["swapImage"]["shapeName"])
    if "hyperlink" in a:
        _argparse_safe(a, "args.hyperlink.text", a["hyperlink"]["text"])
    for key in ("setFooter", "setNotes", "appendNotes"):
        if key in a:
            _argparse_safe(a, f"args.{key}.text", a[key]["text"])


def _pptx_edit(a: dict, r: Any) -> list[str]:
    argv = [r.inp(a["input"]), f"--output={r.out(a['output'])}"]
    for old, new in a.get("replaceText", []):
        argv += ["--replace-text", old, new]
    if "chartData" in a:
        argv.append(f"--chart-data={r.json_file('chart.json', a['chartData'])}")
    if "swapImage" in a:
        s = a["swapImage"]
        argv += ["--swap-image", str(s["slide"]), s["shapeName"], r.inp(s["image"])]
    if "removeSlide" in a:
        argv.append(f"--remove-slide={a['removeSlide']}")
    if "moveSlide" in a:
        argv += ["--move-slide", str(a["moveSlide"]["from"]), str(a["moveSlide"]["to"])]
    if "duplicateSlide" in a:
        argv.append(f"--duplicate-slide={a['duplicateSlide']}")
    if "setBackground" in a:
        argv += ["--set-background", str(a["setBackground"]["slide"]), a["setBackground"]["color"]]
    if "hyperlink" in a:
        h = a["hyperlink"]
        argv += ["--hyperlink", str(h["slide"]), h["text"], h["url"]]
    if "enableSlideNumber" in a:
        argv.append(f"--enable-slide-number={a['enableSlideNumber']}")
    for key, flag in (("setFooter", "--set-footer"), ("setNotes", "--set-notes"),
                      ("appendNotes", "--append-notes")):
        if key in a:
            argv += [flag, str(a[key]["slide"]), a[key]["text"]]
    return argv


_IDX_N = Obj({"index": Int(1, 1_048_576), "count": Int(1, 100_000)}, required=("index",))
_XL_CELL = Str(max=12, min=2, pattern=r"^[A-Za-z]{1,3}[0-9]{1,7}$", desc="A1-style cell")
_XL_RANGE = Str(max=50, min=2, pattern=r"^[A-Za-z]{1,3}[0-9]{1,7}(:[A-Za-z]{1,3}[0-9]{1,7})?$")
_XL_NAME = Str(max=255, min=1, pattern=r"^[A-Za-z_][A-Za-z0-9_.]*$")
_XL_SHEET = Str(max=31, min=1, pattern=r"^[^\[\]:*?/\\]+$")
_XL_EDIT_OPS = ("renameSheet", "copySheet", "insertRows", "deleteRows", "insertCols",
                "deleteCols", "set", "append", "addTable", "tableAppend", "defineName",
                "deleteName", "hyperlink", "note", "clearNote", "protect", "recalc")


def _xlsx_edit_check(a: dict) -> None:
    if not any(k in a for k in _XL_EDIT_OPS):
        raise Invalid("args", f"at least one edit is required: {list(_XL_EDIT_OPS)}")
    for i, h in enumerate(a.get("hyperlink", [])):
        if "|" in h["url"]:
            raise Invalid(f"args.hyperlink[{i}].url", "must not contain '|'")
    for i, n in enumerate(a.get("note", [])):
        if "|" in n["text"]:
            raise Invalid(f"args.note[{i}].text", "must not contain '|'")
    if "unlock" in a.get("protect", {}) and not a["protect"]["unlock"]:
        raise Invalid("args.protect.unlock", "must not be empty when given")


def _idx(o: dict) -> str:
    return f"{o['index']}:{o.get('count', 1)}"


def _json_compact(v: Any) -> str:
    import json
    return json.dumps(v, ensure_ascii=False, separators=(",", ":"))


def _xlsx_edit(a: dict, r: Any) -> list[str]:
    argv = [r.inp(a["input"]), f"--out={r.out(a['output'])}"]
    _opt(argv, "--sheet", a.get("sheet"))
    for o in a.get("renameSheet", []):
        argv.append(f"--rename-sheet={o['from']}:{o['to']}")
    for o in a.get("copySheet", []):
        argv.append(f"--copy-sheet={o['from']}:{o['to']}")
    for key, flag in (("insertRows", "--insert-rows"), ("deleteRows", "--delete-rows"),
                      ("insertCols", "--insert-cols"), ("deleteCols", "--delete-cols")):
        for o in a.get(key, []):
            argv.append(f"{flag}={_idx(o)}")
    for o in a.get("set", []):
        argv.append(f"--set={o['cell']}={o['value']}")
    for row in a.get("append", []):
        argv.append(f"--append={_json_compact(row)}")
    for o in a.get("addTable", []):
        style = f":{o['style']}" if "style" in o else ""
        argv.append(f"--add-table={o['name']}:{o['range']}{style}")
    for o in a.get("tableAppend", []):
        argv.append(f"--table-append={o['name']}={_json_compact(o['row'])}")
    for o in a.get("defineName", []):
        argv.append(f"--define-name={o['name']}={o['ref']}")
    for name in a.get("deleteName", []):
        argv.append(f"--delete-name={name}")
    for o in a.get("hyperlink", []):
        text = f"|{o['text']}" if "text" in o else ""
        argv.append(f"--hyperlink={o['cell']}={o['url']}{text}")
    for o in a.get("note", []):
        author = f"|{o['author']}" if "author" in o else ""
        argv.append(f"--note={o['cell']}={o['text']}{author}")
    for cell in a.get("clearNote", []):
        argv.append(f"--clear-note={cell}")
    if "protect" in a:
        p = a["protect"]
        argv.append(f"--protect={p['password']}" if "password" in p else "--protect")
        for rng in p.get("unlock", []):
            argv.append(f"--unlock={rng}")
    _flag(argv, "--recalc", a.get("recalc"))
    return argv


def _xlsx_restructure_check(a: dict) -> None:
    idx = a["index"]
    if a["op"].endswith("_rows"):
        if not isinstance(idx, int):
            raise Invalid("args.index", "must be a 1-based row number for row operations")
    elif isinstance(idx, str) and not re.fullmatch(r"[A-Za-z]{1,3}", idx):
        raise Invalid("args.index", "must be a column letter (A..XFD) or 1-based number")


def _xlsx_restructure(a: dict, r: Any) -> list[str]:
    argv = [r.inp(a["input"]), f"--out={r.out(a['output'])}"]
    _opt(argv, "--sheet", a.get("sheet"))
    flag = "--" + a["op"].replace("_", "-")
    argv.append(f"{flag}={a['index']}:{a.get('count', 1)}")
    return argv


def _xlsx_recalc(a: dict, r: Any) -> list[str]:
    return [r.inp(a["input"]), f"--out={r.out(a['output'])}", f"--timeout={LO_TIMEOUT - 20}"]


def _pdf_secure_check(a: dict) -> None:
    if a["mode"] == "encrypt":
        _need(a, "userPassword", when="mode is 'encrypt'")
        _forbid(a, "password", when="mode is 'encrypt'")
    else:
        _need(a, "password", when="mode is 'decrypt'")
        _forbid(a, "userPassword", "ownerPassword", when="mode is 'decrypt'")


def _pdf_secure(a: dict, r: Any) -> list[str]:
    argv = [r.inp(a["input"]), f"--output={r.out(a['output'])}", f"--{a['mode']}"]
    _opt(argv, "--user-password", a.get("userPassword"))
    _opt(argv, "--owner-password", a.get("ownerPassword"))
    _opt(argv, "--password", a.get("password"))
    return argv


# --- office_convert (our own; runs the soffice wrapper directly) ------------------

CONVERT_SOURCES = {
    "pdf": (".docx", ".doc", ".odt", ".rtf", ".xlsx", ".xls", ".ods", ".pptx", ".ppt", ".odp"),
    "docx": (".doc", ".odt", ".rtf", ".docx"),
    "xlsx": (".xls", ".ods", ".xlsx"),
    "pptx": (".ppt", ".odp", ".pptx"),
}
CONVERT_FILTERS = {
    "pdf": "pdf",
    "docx": 'docx:MS Word 2007 XML',
    "xlsx": 'xlsx:Calc MS Excel 2007 XML',
    "pptx": 'pptx:Impress MS PowerPoint 2007 XML',
}
CONVERT_INPUT_EXTS = tuple(sorted({e for v in CONVERT_SOURCES.values() for e in v}))


def _office_convert_check(a: dict) -> None:
    fmt = a["format"]
    if not a["output"].lower().endswith("." + fmt):
        raise Invalid("args.output", f"extension must be .{fmt}")


def _office_convert(a: dict, r: Any) -> list[str]:
    src = r.inp(a["input"])
    if not src.lower().endswith(CONVERT_SOURCES[a["format"]]):
        raise Invalid("args.input", f"cannot convert this file type to {a['format']}")
    r.expect_output(a["output"])
    return [r.soffice, "--convert-to", CONVERT_FILTERS[a["format"]],
            "--outdir", r.convert_dir(), src]


def _office_convert_post(a: dict, r: Any) -> None:
    r.adopt_converted(a["input"], a["format"], a["output"])


# --- table ------------------------------------------------------------------------

def _o(fields: dict, required: tuple[str, ...] = ()) -> dict:
    return Obj(fields, required=required)


TOOLS: dict[str, Tool] = {}


def _add(t: Tool) -> None:
    TOOLS[t.name] = t


_add(Tool(
    "docx_read", MS + "docx_read.py",
    _o({"input": Path(*DOCX), "mode": Enum("text", "structure", "styles", "revisions", "images"),
        "outputDir": DIR_NAME}, ("input",)),
    _docx_read, "read", "Read a .docx: text, outline, styles used, revision markers, or extract images.",
    'JSON. text: {"body":[str],"tables":[[[str]]],"headers":[str],"footers":[str]}; '
    'structure: {"outline":[{"index","level","text"}],"paragraph_count","table_count","tables","section_count"}; '
    'styles: {"styles":[str]}; revisions: {"insertions","deletions","format_changes","comments","has_tracked_changes"}; '
    'images: {"images":[path]}',
    "images mode: files in <outputDir> (default 'images')",
    check=_docx_read_check, output_exts=IMAGES + (".emf", ".wmf", ".tif", ".tiff", ".svg"),
))
_add(Tool(
    "pptx_read", MS + "pptx_read.py",
    _o({"input": Path(*PPTX), "mode": Enum("outline", "notes", "images"), "outputDir": DIR_NAME}, ("input",)),
    _pptx_read, "read", "Read a .pptx: slide outline (texts, tables, charts, images, notes), notes only, or export images.",
    'JSON (ASCII-escaped). outline: {"ok","slide_size_inches","slide_count","layouts_available","slides":[{"index","layout","texts","tables","images","charts","notes"}]}; '
    'notes: {"ok","notes":[str|null]}; images: {"ok","exported":[path]}',
    "images mode: files in <outputDir> (default 'images')",
    check=_pptx_read_check, output_exts=IMAGES + (".emf", ".wmf", ".tif", ".tiff", ".svg"),
))
_add(Tool(
    "xlsx_read", MS + "xlsx_read.py",
    _o({"input": Path(*XLSX), "mode": Enum("sheets", "json", "csv", "formulas", "notes", "names"),
        "sheet": SHEET, "dataOnly": Bool(desc="cached formula results instead of formulas")}, ("input",)),
    _xlsx_read, "read", "Read an .xlsx: sheet inventory, one sheet as JSON/CSV, formulas, notes, defined names.",
    'JSON except mode csv (CSV text). sheets: {"sheets":[{"name","dimensions","max_row","max_col","merged","charts","freeze_panes","autofilter","tables","protected"}],"defined_names"}; '
    'json: {"sheet","rows":[[scalar]]}; formulas: {"formulas":[{"sheet","cell","formula","cached"}]}; notes: {"notes":[...]}; names: {"defined_names":{}}',
    "none",
))
_add(Tool(
    "pdf_read", PDF + "pdf_read.py",
    _o({"input": Path(*PDFX), "mode": Enum("text", "tables", "meta", "fields"),
        "csvDir": DIR_NAME, "password": PASSWORD}, ("input",)),
    _pdf_read, "read", "Read a PDF: per-page text, tables, metadata/scanned-page check, or form fields.",
    'JSON. text: {"page_count","pages":[str]}; tables: {"table_count","tables":[{"page","index","rows"}],"csv_files"?}; '
    'meta: {"encrypted","page_count","metadata","pages":[{"page","width","height","rotation"}],"likely_scanned_pages","note"?}; '
    'fields: {"field_count","fields":{name:{"type","value","options"?}}}',
    "tables mode with csvDir: page<N>_table<M>.csv files in <csvDir>",
    check=_pdf_read_check, output_exts=CSV,
))
_add(Tool(
    "pdf_meta", PDF + "pdf_meta.py",
    _o({"input": Path(*PDFX), "mode": Enum(*PDF_META_MODES), "output": Name(*PDFX),
        "outputDir": DIR_NAME, "attachment": Path(),
        "title": Str(max=1000), "author": Str(max=1000), "subject": Str(max=1000),
        "keywords": Str(max=1000), "password": PASSWORD}, ("input", "mode")),
    _pdf_meta, "read (list/extract) | write (set/clear/attach)",
    "PDF attachments (list/extract) and DocInfo metadata (set/clear), embed a file attachment.",
    'JSON. list_attachments: {"attachment_count","attachments":[str]}; extract_attachments: {"extracted":[path]}; '
    'set: {"output","set":{}}; clear: {"output","cleared":true}; attach: {"output","attached":name}',
    "set/clear/attach: <output> (.pdf); extract_attachments: files in <outputDir> (default 'attachments')",
    check=_pdf_meta_check, output_exts=("*",),
))
_add(Tool(
    "xlsx_to_csv", MS + "xlsx_to_csv.py",
    _o({"input": Path(*XLSX), "output": Name(*CSV), "sheet": SHEET, "encoding": ENCODING,
        "delimiter": DELIMITER, "dataOnly": Bool()}, ("input", "output")),
    _xlsx_to_csv, "read", "Export one sheet of an .xlsx to CSV.",
    'JSON {"ok","output","sheet","rows"}', "<output> (.csv)",
))
_add(Tool(
    "pdf_page_image", PDF + "pdf_page_image.py",
    _o({"input": Path(*PDFX), "pages": PageSpec(), "dpi": Int(36, 300),
        "outputDir": DIR_NAME, "prefix": PREFIX, "password": PASSWORD}, ("input",)),
    _pdf_page_image, "read", "Render PDF pages to PNG (pypdfium2).",
    'JSON {"rendered":true,"dpi","page_count","files":[path]}',
    "<outputDir>/<prefix><NNN>.png (defaults 'pages', 'page', dpi 150)",
    output_exts=(".png",),
))
_add(Tool(
    "docx_create", MS + "docx_create.py",
    _o({"output": Name(*DOCX), "spec": specs.DOCX_CREATE_SPEC}, ("output", "spec")),
    _docx_create, "write", "Create a .docx from a JSON spec (headings, paragraphs/runs, lists, tables, images, TOC).",
    'JSON {"ok":true,"output","blocks"}', "<output> (.docx)",
))
_add(Tool(
    "docx_template", MS + "docx_template.py",
    _o({"input": Path(*DOCX), "output": Name(*DOCX),
        "values": MapS(Str(max=20_000), key_pattern=r"^[A-Za-z0-9_.-]{1,100}$", max_keys=1000),
        "strict": Bool(desc="fail (exit 1) if any {{token}} remains")}, ("input", "output", "values")),
    _docx_template, "write", "Fill {{token}} placeholders in a .docx template.",
    'JSON {"ok","output","filled":{token:count},"unfilled_tokens":[str]}', "<output> (.docx)",
))
_add(Tool(
    "pptx_create", MS + "pptx_create.py",
    _o({"output": Name(*PPTX), "spec": specs.PPTX_CREATE_SPEC}, ("output", "spec")),
    _pptx_create, "write", "Create a .pptx from a JSON deck spec.",
    'JSON {"ok":true,"output","slides"}', "<output> (.pptx)",
))
_add(Tool(
    "pptx_from_template", MS + "pptx_from_template.py",
    _o({"input": Path(*PPTX), "output": Name(*PPTX),
        "values": MapS(Str(max=20_000), key_pattern=r"^[^{}\x00-\x1f]{1,100}$", max_keys=1000),
        "addSlides": specs.PPTX_ADD_SLIDES_SPEC}, ("input", "output")),
    _pptx_from_template, "write", "Fill {{tokens}} in a .pptx template and/or append slides from its layouts.",
    'JSON {"ok":true,"output","tokens_filled"}', "<output> (.pptx)",
))
_add(Tool(
    "xlsx_create", MS + "xlsx_create.py",
    _o({"output": Name(*XLSX), "spec": specs.XLSX_CREATE_SPEC}, ("output", "spec")),
    _xlsx_create, "write", "Create an .xlsx from a JSON spec (cells, styles, formulas, charts, tables, validation).",
    'JSON {"ok":true,"output","sheets":[str]}', "<output> (.xlsx)",
))
_add(Tool(
    "csv_to_xlsx", MS + "csv_to_xlsx.py",
    _o({"input": Path(*CSV), "output": Name(*XLSX), "sheetName": _XL_SHEET, "encoding": ENCODING,
        "delimiter": DELIMITER, "noInfer": Bool(), "plain": Bool()}, ("input", "output")),
    _csv_to_xlsx, "write", "Convert a CSV to a styled .xlsx with type inference.",
    'JSON {"ok":true,"output","rows"}', "<output> (.xlsx)",
))
_add(Tool(
    "pdf_create", PDF + "pdf_create.py",
    _o({"output": Name(*PDFX), "spec": specs.PDF_CREATE_SPEC}, ("output", "spec")),
    _pdf_create, "write", "Create a PDF from a JSON spec (reportlab; Pretendard font for Korean).",
    'JSON {"output","elements"}', "<output> (.pdf)",
))
_add(Tool(
    "pdf_merge", PDF + "pdf_merge.py",
    _o({"inputs": Arr(Path(*PDFX), min=2, max=50), "output": Name(*PDFX),
        "bookmarks": Bool(desc="one bookmark per input (its base name)")}, ("inputs", "output")),
    _pdf_merge, "write", "Merge PDFs in order.",
    'JSON {"output","inputs","page_count"}', "<output> (.pdf)",
))
_add(Tool(
    "pdf_split", PDF + "pdf_split.py",
    _o({"input": Path(*PDFX), "output": Name(*PDFX), "pages": PageSpec(),
        "rotate": Enum(0, 90, 180, 270, -90, -180, -270), "compress": Bool(), "password": PASSWORD},
       ("input", "output", "pages")),
    _pdf_split, "write", "Extract page ranges (optionally rotate/compress) into a new PDF.",
    'JSON {"output","page_count","rotated"}', "<output> (.pdf)",
))
_add(Tool(
    "pdf_watermark", PDF + "pdf_watermark.py",
    _o({"input": Path(*PDFX), "stamp": Path(*PDFX), "output": Name(*PDFX),
        "under": Bool(desc="place under page content"), "password": PASSWORD},
       ("input", "stamp", "output")),
    _pdf_watermark, "write", "Overlay/underlay page 1 of a stamp PDF onto every page.",
    'JSON {"output","page_count","mode":"over"|"under"}', "<output> (.pdf)",
))
_add(Tool(
    "pdf_stamp", PDF + "pdf_stamp.py",
    _o({"input": Path(*PDFX), "output": Name(*PDFX),
        "text": Str(max=1000, min=1), "image": Path(".png", ".jpg", ".jpeg"),
        "x": Num(-14_400, 14_400, desc="points, origin bottom-left"), "y": Num(-14_400, 14_400),
        "pages": PageSpec(), "font": Enum(*STAMP_FONTS, desc="default Pretendard"),
        "fontSize": Num(1, 500), "color": Str(max=7, min=7, pattern=r"^#[0-9A-Fa-f]{6}$"),
        "rotation": Num(-360, 360), "opacity": Num(0, 1), "width": Num(1, 14_400),
        "height": Num(1, 14_400), "under": Bool(), "password": PASSWORD},
       ("input", "output", "x", "y")),
    _pdf_stamp, "write", "Stamp text or an image at coordinates on selected pages.",
    'JSON {"output","stamped_pages":[int],"kind":"text"|"image"}', "<output> (.pdf)",
    check=_pdf_stamp_check,
))
_add(Tool(
    "pdf_make_form", PDF + "pdf_make_form.py",
    _o({"output": Name(*PDFX), "spec": specs.PDF_FORM_SPEC}, ("output", "spec")),
    _pdf_make_form, "write", "Create a fillable AcroForm PDF from a JSON spec.",
    'JSON {"output","pages","fields":[{"name","type","page"}]}', "<output> (.pdf)",
))
_add(Tool(
    "pdf_fill_form", PDF + "pdf_fill_form.py",
    _o({"input": Path(*PDFX), "output": Name(*PDFX),
        "fields": MapS(Union(Str(max=5000), Bool()),
                       key_pattern=r"^[^\x00-\x1f]{1,255}$", max_keys=2000),
        "flatten": Bool(), "password": PASSWORD}, ("input", "output", "fields")),
    _pdf_fill_form, "write", "Fill AcroForm fields (text: string, checkbox: boolean, radio/dropdown: export value).",
    'JSON {"output","filled":[str],"skipped":[str],"flattened"}', "<output> (.pdf)",
))
_add(Tool(
    "pptx_render", MS + "pptx_render.py",
    _o({"input": Path(*PPTX), "outputDir": DIR_NAME, "prefix": PREFIX, "dpi": Int(36, 200)}, ("input",)),
    _pptx_render, "write", "Render each slide to PNG (LibreOffice -> PDF -> pdftoppm).",
    'JSON {"rendered":true,"files":[path]}',
    "<outputDir>/<prefix>-<N>.png (defaults 'slides', 'slide', dpi 100)",
    libreoffice=True, output_exts=(".png",),
))
_add(Tool(
    "docx_edit", MS + "docx_edit.py",
    _o({"input": Path(*DOCX), "output": Name(*DOCX), "op": Enum(*DOCX_EDIT_OPS),
        "find": Str(max=5000, min=1), "replace": Str(max=20_000), "bodyOnly": Bool(),
        "table": Int(0, 10_000), "row": Int(0, 100_000), "col": Int(0, 1000),
        "text": Str(max=20_000), "index": Int(0, 1_000_000), "style": Str(max=100, min=1)},
       ("input", "output", "op")),
    _docx_edit, "write-or-destructive", "Edit a .docx: replace text, set table cell, insert/delete/style paragraph, normalize runs, TOC, page numbers.",
    'JSON {"ok":true,"output", ...op result}', "<output> (.docx)",
    check=_docx_edit_check,
))
_add(Tool(
    "docx_comments", MS + "docx_comments.py",
    _o({"input": Path(*DOCX), "op": Enum("list", "add", "delete"), "output": Name(*DOCX),
        "target": Str(max=5000, min=1), "text": Str(max=20_000, min=1), "author": Str(max=200, min=1),
        "initials": Str(max=20), "id": Str(max=20, min=1, pattern=r"^[0-9]+$")},
       ("input", "op")),
    _docx_comments, "read (list) | write-or-destructive (add/delete)",
    "List, add (anchored to first occurrence of target text), or delete comments.",
    'JSON. list: {"ok":true,"comments":[{"id","author","initials","date","text","anchored_text"}]}; '
    'add: {"ok":true,"comment_id","native_api","anchored_to","output"}; delete: {"ok":true,"deleted_id","output"}; '
    'failure (exit 1): {"ok":false,"error"}',
    "add/delete: <output> (.docx)",
    check=_docx_comments_check,
))
_add(Tool(
    "docx_revisions", MS + "docx_revisions.py",
    _o({"input": Path(*DOCX), "op": Enum("list", "accept_all", "reject_all", "accept", "reject"),
        "output": Name(*DOCX), "id": Str(max=20, min=1, pattern=r"^[0-9]+$")}, ("input", "op")),
    _docx_revisions, "read (list) | write-or-destructive",
    "List, accept, or reject tracked changes (all or by id).",
    'JSON. list: {"ok":true,"revisions":[{"id","author","date","type","text"}]}; '
    'others: {"ok":true,"output","resolved","action"}; failure (exit 1): {"ok":false,"error"}',
    "accept*/reject*: <output> (.docx)",
    check=_docx_revisions_check,
))
_add(Tool(
    "pptx_edit", MS + "pptx_edit.py",
    _o({"input": Path(*PPTX), "output": Name(*PPTX),
        "replaceText": Arr(Arr(Str(max=5000), min=2, max=2), min=1, max=200, desc="[[old, new], ...]"),
        "chartData": specs.PPTX_CHART_DATA_SPEC,
        "swapImage": _o({"slide": _SLIDE, "shapeName": Str(max=255, min=1),
                         "image": Path(".png", ".jpg", ".jpeg", ".gif", ".bmp")},
                        ("slide", "shapeName", "image")),
        "removeSlide": _SLIDE,
        "moveSlide": _o({"from": _SLIDE, "to": _SLIDE}, ("from", "to")),
        "duplicateSlide": _SLIDE,
        "setBackground": _o({"slide": _SLIDE, "color": specs.Hex6()}, ("slide", "color")),
        "hyperlink": _o({"slide": _SLIDE, "text": Str(max=1000, min=1), "url": Url()}, ("slide", "text", "url")),
        "enableSlideNumber": _SLIDE,
        "setFooter": _o({"slide": _SLIDE, "text": Str(max=1000)}, ("slide", "text")),
        "setNotes": _o({"slide": _SLIDE, "text": Str(max=20_000)}, ("slide", "text")),
        "appendNotes": _o({"slide": _SLIDE, "text": Str(max=20_000)}, ("slide", "text")),
        }, ("input", "output")),
    _pptx_edit, "write-or-destructive",
    "Edit a .pptx: replace text, chart data, swap image, remove/move/duplicate slides, background, hyperlink, slide number, footer, notes.",
    'JSON {"ok":true,"replacements", ...flags,"output"}', "<output> (.pptx)",
    check=_pptx_edit_check,
))
_add(Tool(
    "xlsx_edit", MS + "xlsx_edit.py",
    _o({"input": Path(*XLSX), "output": Name(*XLSX), "sheet": SHEET,
        "renameSheet": Arr(_o({"from": _XL_SHEET, "to": _XL_SHEET}, ("from", "to")), min=1, max=50),
        "copySheet": Arr(_o({"from": _XL_SHEET, "to": _XL_SHEET}, ("from", "to")), min=1, max=50),
        "insertRows": Arr(_IDX_N, min=1, max=100), "deleteRows": Arr(_IDX_N, min=1, max=100),
        "insertCols": Arr(_IDX_N, min=1, max=100), "deleteCols": Arr(_IDX_N, min=1, max=100),
        "set": Arr(_o({"cell": _XL_CELL, "value": Str(max=8000)}, ("cell", "value")), min=1, max=5000,
                   desc="value is type-inferred: int, float, true/false, ISO date, '=...' formula, else text"),
        "append": Arr(Arr(Scalar(), max=16_384), min=1, max=5000),
        "addTable": Arr(_o({"name": _XL_NAME, "range": Str(max=50, pattern=r"^[A-Za-z]{1,3}[0-9]{1,7}:[A-Za-z]{1,3}[0-9]{1,7}$"),
                            "style": Str(max=100, min=1, pattern=r"^[A-Za-z0-9]+$")}, ("name", "range")), min=1, max=50),
        "tableAppend": Arr(_o({"name": _XL_NAME,
                               "row": Arr(Scalar(), max=16_384)},
                              ("name", "row")), min=1, max=5000),
        "defineName": Arr(_o({"name": _XL_NAME, "ref": Str(max=2000, min=1)}, ("name", "ref")), min=1, max=100),
        "deleteName": Arr(_XL_NAME, min=1, max=100),
        "hyperlink": Arr(_o({"cell": _XL_CELL, "url": Url(), "text": Str(max=2000)}, ("cell", "url")), min=1, max=1000),
        "note": Arr(_o({"cell": _XL_CELL, "text": Str(max=20_000), "author": Str(max=200, min=1)}, ("cell", "text")),
                    min=1, max=1000),
        "clearNote": Arr(_XL_CELL, min=1, max=1000),
        "protect": _o({"password": Str(max=255, min=1), "unlock": Arr(_XL_RANGE, max=500)}),
        "recalc": Bool(desc="set fullCalcOnLoad (Excel/LibreOffice recompute on open)"),
        }, ("input", "output")),
    _xlsx_edit, "write-or-destructive",
    "Edit an .xlsx (applied in this order): rename/copy sheets, insert/delete rows/cols (no reference shifting), set cells, append rows, tables, names, hyperlinks, notes, protection, recalc flag.",
    'JSON {"ok":true,"output","sheet","changes":[str]}', "<output> (.xlsx)",
    check=_xlsx_edit_check,
))
_add(Tool(
    "xlsx_restructure", MS + "xlsx_restructure.py",
    _o({"input": Path(*XLSX), "output": Name(*XLSX), "sheet": SHEET,
        "op": Enum("insert_rows", "delete_rows", "insert_cols", "delete_cols"),
        "index": Union(
            Int(1, 1_048_576), Str(max=3, min=1, pattern=r"^[A-Za-z]{1,3}$"),
            desc="1-based row/column number, or column letter for *_cols"),
        "count": Int(1, 100_000)}, ("input", "output", "op", "index")),
    _xlsx_restructure, "write-or-destructive",
    "Reference-aware insert/delete of rows/columns (rewrites formulas, merges, filters, validations, tables, names).",
    'JSON {"ok":true,"sheet","axis","op","index","count","formulas","merges","tables","defined_names","validations","conditional_formats","not_shifted","output"}',
    "<output> (.xlsx)",
    check=_xlsx_restructure_check,
))
_add(Tool(
    "xlsx_recalc", MS + "xlsx_recalc.py",
    _o({"input": Path(*XLSX), "output": Name(*XLSX)}, ("input", "output")),
    _xlsx_recalc, "write-or-destructive", "Recalculate all formulas with LibreOffice and save cached values.",
    'JSON {"ok":true,"recalculated":true,"output","formula_cells","with_cached_values"}', "<output> (.xlsx)",
    libreoffice=True,
))
_add(Tool(
    "pdf_secure", PDF + "pdf_secure.py",
    _o({"input": Path(*PDFX), "output": Name(*PDFX), "mode": Enum("encrypt", "decrypt"),
        "userPassword": PASSWORD, "ownerPassword": PASSWORD, "password": PASSWORD},
       ("input", "output", "mode")),
    _pdf_secure, "write", "Encrypt (AES-256) or decrypt a PDF. Passwords come from the user's approval card only.",
    'JSON {"output","action":"encrypted"|"decrypted","page_count"}', "<output> (.pdf)",
    check=_pdf_secure_check,
))
_add(Tool(
    "office_convert", None,
    _o({"input": Path(*CONVERT_INPUT_EXTS), "output": Name(".pdf", ".docx", ".xlsx", ".pptx"),
        "format": Enum("pdf", "docx", "xlsx", "pptx")}, ("input", "output", "format")),
    _office_convert, "write",
    "Convert with LibreOffice: Word/Excel/PowerPoint/ODF -> PDF, or legacy .doc/.xls/.ppt/ODF -> OOXML.",
    'JSON {"ok":true,"output","format"} (built by the runner)', "<output> (.pdf/.docx/.xlsx/.pptx)",
    libreoffice=True, check=_office_convert_check, post=_office_convert_post,
))
