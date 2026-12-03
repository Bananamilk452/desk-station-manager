"""Tiny declarative schema for tool args (validated strictly, exported to tools.json).

Rules shared by every schema:
- unknown object keys are rejected,
- ``null`` is rejected everywhere except inside ``Scalar()``,
- booleans are never accepted as numbers,
- string length and array/object sizes are always bounded.
"""
from __future__ import annotations

import math
import re
from typing import Any

from .paths import PathError, check_name, check_rel_path

MAX_STR = 20_000


class Invalid(ValueError):
    def __init__(self, where: str, message: str) -> None:
        super().__init__(f"{where}: {message}")
        self.where = where
        self.message = message


class InputRef:
    """Placeholder for an input file; resolved to a staged local path later."""

    __slots__ = ("index",)

    def __init__(self, index: int) -> None:
        self.index = index

    def __repr__(self) -> str:
        return f"InputRef({self.index})"


class Ctx:
    """Collects input file references seen while validating."""

    def __init__(self) -> None:
        self.inputs: list[tuple[str, tuple[str, ...]]] = []

    def add_input(self, rel: str, exts: tuple[str, ...], where: str) -> InputRef:
        if len(self.inputs) >= 64:
            raise Invalid(where, "too many input files (max 64)")
        try:
            check_rel_path(rel)
        except PathError as exc:
            raise Invalid(where, str(exc)) from None
        if exts and not rel.lower().endswith(exts):
            raise Invalid(where, f"extension must be one of {list(exts)}")
        self.inputs.append((rel, exts))
        return InputRef(len(self.inputs) - 1)


# --- constructors -----------------------------------------------------------

def Str(max: int = MAX_STR, min: int = 0, pattern: str | None = None,
        desc: str | None = None, no_img_markup: bool = False) -> dict:
    return {"t": "str", "max": max, "min": min, "pattern": pattern,
            "desc": desc, "no_img": no_img_markup}


def Int(min: int | None = None, max: int | None = None, desc: str | None = None) -> dict:
    return {"t": "int", "min": min, "max": max, "desc": desc}


def Num(min: float | None = None, max: float | None = None, desc: str | None = None) -> dict:
    return {"t": "num", "min": min, "max": max, "desc": desc}


def Bool(desc: str | None = None) -> dict:
    return {"t": "bool", "desc": desc}


def Enum(*values: Any, desc: str | None = None) -> dict:
    return {"t": "enum", "values": list(values), "desc": desc}


def Obj(fields: dict[str, dict], required: tuple[str, ...] = (), desc: str | None = None) -> dict:
    return {"t": "obj", "fields": fields, "required": tuple(required), "desc": desc}


def Map(values: dict, key_pattern: str = r"^.{1,255}$", max_keys: int = 1000,
        desc: str | None = None) -> dict:
    return {"t": "map", "values": values, "key_pattern": key_pattern,
            "max_keys": max_keys, "desc": desc}


def Arr(items: dict, min: int = 0, max: int = 10_000, desc: str | None = None) -> dict:
    return {"t": "arr", "items": items, "min": min, "max": max, "desc": desc}


def Union(*options: dict, desc: str | None = None) -> dict:
    return {"t": "union", "options": list(options), "desc": desc}


def Scalar(desc: str | None = None) -> dict:
    """string | number | boolean | null (cell values)."""
    return {"t": "scalar", "desc": desc}


def Path(*exts: str, desc: str | None = None) -> dict:
    """Input file, relative to FILES_ROOT."""
    return {"t": "path", "exts": tuple(e.lower() for e in exts), "desc": desc}


def Name(*exts: str, desc: str | None = None) -> dict:
    """Output file/dir base name inside the job's scratch dir."""
    return {"t": "name", "exts": tuple(e.lower() for e in exts), "desc": desc}


PAGESPEC_RE = r"^\s*(\d*-?\d*)(\s*,\s*\d*-?\d*)*\s*$"


def PageSpec(desc: str | None = "1-based pages, e.g. '1-3,5,9-'") -> dict:
    return Str(max=200, min=1, pattern=PAGESPEC_RE, desc=desc)


def Hex6(desc: str | None = "RRGGBB hex color") -> dict:
    return Str(max=6, min=6, pattern=r"^[0-9A-Fa-f]{6}$", desc=desc)


def Url(desc: str | None = "http(s) or mailto URL") -> dict:
    return Str(max=2000, min=1, pattern=r"^(https?://|mailto:)[^\s\x00-\x1f]+$", desc=desc)


# --- validation -------------------------------------------------------------

_IMG_MARKUP = re.compile(r"<\s*img\b", re.IGNORECASE)


def validate(s: dict, v: Any, where: str, ctx: Ctx) -> Any:
    t = s["t"]
    if t == "str":
        if not isinstance(v, str):
            raise Invalid(where, "must be a string")
        if len(v) > s["max"] or len(v) < s["min"]:
            raise Invalid(where, f"length must be {s['min']}..{s['max']}")
        if "\x00" in v:
            raise Invalid(where, "must not contain NUL")
        if s["pattern"] and not re.fullmatch(s["pattern"], v):
            raise Invalid(where, "has an invalid format")
        if s["no_img"] and _IMG_MARKUP.search(v):
            raise Invalid(where, "<img> markup is not allowed")
        return v
    if t == "int":
        if isinstance(v, bool) or not isinstance(v, int):
            raise Invalid(where, "must be an integer")
        _range(s, v, where)
        return v
    if t == "num":
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
            raise Invalid(where, "must be a finite number")
        _range(s, v, where)
        return v
    if t == "bool":
        if not isinstance(v, bool):
            raise Invalid(where, "must be a boolean")
        return v
    if t == "enum":
        if isinstance(v, bool) or v not in s["values"]:
            raise Invalid(where, f"must be one of {s['values']}")
        return v
    if t == "scalar":
        if v is None or isinstance(v, bool):
            return v
        if isinstance(v, (int, float)):
            if not math.isfinite(v):
                raise Invalid(where, "must be finite")
            return v
        if isinstance(v, str):
            if len(v) > MAX_STR or "\x00" in v:
                raise Invalid(where, f"string too long (max {MAX_STR}) or contains NUL")
            return v
        raise Invalid(where, "must be a string, number, boolean or null")
    if t == "obj":
        if not isinstance(v, dict):
            raise Invalid(where, "must be an object")
        unknown = sorted(set(v) - set(s["fields"]))
        if unknown:
            raise Invalid(where, f"unknown keys {unknown}")
        for req in s["required"]:
            if req not in v:
                raise Invalid(f"{where}.{req}", "is required")
        return {k: validate(s["fields"][k], val, f"{where}.{k}", ctx) for k, val in v.items()}
    if t == "map":
        if not isinstance(v, dict):
            raise Invalid(where, "must be an object")
        if len(v) > s["max_keys"]:
            raise Invalid(where, f"too many keys (max {s['max_keys']})")
        out = {}
        for k, val in v.items():
            if not re.fullmatch(s["key_pattern"], k):
                raise Invalid(where, f"invalid key {k[:40]!r}")
            out[k] = validate(s["values"], val, f"{where}.{k}", ctx)
        return out
    if t == "arr":
        if not isinstance(v, list):
            raise Invalid(where, "must be an array")
        if not s["min"] <= len(v) <= s["max"]:
            raise Invalid(where, f"must have {s['min']}..{s['max']} items")
        return [validate(s["items"], item, f"{where}[{i}]", ctx) for i, item in enumerate(v)]
    if t == "union":
        errors = []
        for opt in s["options"]:
            probe = Ctx()
            try:
                validate(opt, v, where, probe)
            except Invalid as exc:
                errors.append(exc.message)
                continue
            return validate(opt, v, where, ctx)
        raise Invalid(where, "does not match any allowed shape (" + "; ".join(errors[:3]) + ")")
    if t == "path":
        if not isinstance(v, str):
            raise Invalid(where, "must be a relative path string")
        return ctx.add_input(v, s["exts"], where)
    if t == "name":
        if not isinstance(v, str):
            raise Invalid(where, "must be a file name string")
        try:
            check_name(v, s["exts"])
        except PathError as exc:
            raise Invalid(where, str(exc)) from None
        return v
    raise AssertionError(f"unknown schema type {t}")


def _range(s: dict, v: float, where: str) -> None:
    if s["min"] is not None and v < s["min"]:
        raise Invalid(where, f"must be >= {s['min']}")
    if s["max"] is not None and v > s["max"]:
        raise Invalid(where, f"must be <= {s['max']}")


# --- export -----------------------------------------------------------------

def to_json(s: dict) -> dict:
    t = s["t"]
    out: dict[str, Any]
    if t == "str":
        out = {"type": "string", "maxLength": s["max"]}
        if s["min"]:
            out["minLength"] = s["min"]
        if s["pattern"]:
            out["pattern"] = s["pattern"]
        if s["no_img"]:
            out["x-noImgMarkup"] = True
    elif t in ("int", "num"):
        out = {"type": "integer" if t == "int" else "number"}
        if s["min"] is not None:
            out["minimum"] = s["min"]
        if s["max"] is not None:
            out["maximum"] = s["max"]
    elif t == "bool":
        out = {"type": "boolean"}
    elif t == "enum":
        out = {"enum": s["values"]}
    elif t == "scalar":
        out = {"type": ["string", "number", "boolean", "null"], "maxLength": MAX_STR}
    elif t == "obj":
        out = {"type": "object", "additionalProperties": False,
               "properties": {k: to_json(f) for k, f in s["fields"].items()}}
        if s["required"]:
            out["required"] = list(s["required"])
    elif t == "map":
        out = {"type": "object", "propertyNames": {"pattern": s["key_pattern"]},
               "maxProperties": s["max_keys"], "additionalProperties": to_json(s["values"])}
    elif t == "arr":
        out = {"type": "array", "items": to_json(s["items"]), "maxItems": s["max"]}
        if s["min"]:
            out["minItems"] = s["min"]
    elif t == "union":
        out = {"anyOf": [to_json(o) for o in s["options"]]}
    elif t == "path":
        out = {"type": "string", "x-kind": "inputPath", "maxLength": 1024}
        if s["exts"]:
            out["x-extensions"] = list(s["exts"])
    elif t == "name":
        out = {"type": "string", "x-kind": "outputName", "maxLength": 128}
        if s["exts"]:
            out["x-extensions"] = list(s["exts"])
    else:
        raise AssertionError(t)
    if s.get("desc"):
        out["description"] = s["desc"]
    return out
