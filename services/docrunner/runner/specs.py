"""Schemas of the JSON specs consumed by the vendored Hermes scripts.

Derived from each script's module docstring and the code that reads the
spec (vendor/hermes/*/scripts). Image ``path`` fields are input paths
relative to FILES_ROOT; the runner stages the file and rewrites the path.
"""
from __future__ import annotations

from .schema import (Arr, Bool, Enum, Hex6, Int, Map, Num, Obj, Path, Scalar,
                     Str, Union, Url)

IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".gif", ".bmp")
SHORT = 500
TEXT = 20_000

# --- pdf_create.py ------------------------------------------------------------

_markup = Str(max=TEXT, no_img_markup=True,
              desc="reportlab paragraph mini-markup (<b>, <i>, <u>, <br/>, <font>). "
                   "Escape & < > as &amp; &lt; &gt; for literal text. <img> is rejected.")

PDF_CREATE_SPEC = Obj({
    "title": Str(max=SHORT),
    "author": Str(max=SHORT),
    "page_size": Enum("A4", "letter"),
    "page_numbers": Bool(desc="default true"),
    "elements": Arr(Union(
        Obj({"type": Enum("heading"), "text": _markup, "level": Int(1, 3)}, required=("type",)),
        Obj({"type": Enum("paragraph"), "text": _markup}, required=("type",)),
        Obj({"type": Enum("table"),
             "rows": Arr(Arr(Scalar(), max=100), max=5000, desc="plain cell text, first row is the header"),
             "header": Bool(desc="default true")}, required=("type", "rows")),
        Obj({"type": Enum("image"), "path": Path(*IMAGE_EXTS),
             "width": Num(1, 2000, desc="points"), "height": Num(1, 3000, desc="points")},
            required=("type", "path")),
        Obj({"type": Enum("pagebreak")}, required=("type",)),
    ), max=5000),
}, required=("elements",))

# --- pdf_make_form.py -----------------------------------------------------------

_box = Arr(Num(-10_000, 10_000), min=4, max=4, desc="[x0, y0, x1, y1] in points, origin bottom-left")

PDF_FORM_SPEC = Obj({
    "title": Str(max=SHORT),
    "author": Str(max=SHORT),
    "page_size": Union(Enum("A4", "letter"), Arr(Num(1, 14_400), min=2, max=2)),
    "page_count": Int(1, 100),
    "fields": Arr(Obj({
        "name": Str(max=200, min=1),
        "type": Enum("text", "checkbox", "radio", "dropdown"),
        "page": Int(1, 100),
        "label": Str(max=SHORT),
        "label_box": _box,
        "label_size": Num(4, 72),
        "entry_box": _box,
        "value": Str(max=2000),
        "tooltip": Str(max=SHORT),
        "checked": Bool(),
        "options": Arr(Str(max=200), max=200),
    }, required=("name", "entry_box")), max=500),
}, required=("fields",))

# --- docx_create.py -------------------------------------------------------------

_runs = Arr(Obj({"text": Str(max=TEXT), "bold": Bool(), "italic": Bool(), "underline": Bool()}),
            max=1000)

DOCX_CREATE_SPEC = Obj({
    "page": Obj({
        "width_mm": Num(50, 2000), "height_mm": Num(50, 2000),
        "margins_mm": Obj({"top": Num(0, 500), "bottom": Num(0, 500),
                           "left": Num(0, 500), "right": Num(0, 500)}),
    }),
    "header": Str(max=TEXT),
    "footer": Str(max=TEXT),
    "footer_page_numbers": Bool(desc='adds "Page X of Y" fields to the footer'),
    "styles": Arr(Obj({
        "name": Str(max=100, min=1), "base": Str(max=100), "font": Str(max=100),
        "size_pt": Num(1, 400), "bold": Bool(), "italic": Bool(), "color": Hex6(),
    }, required=("name",)), max=100),
    "blocks": Arr(Union(
        Obj({"type": Enum("heading"), "text": Str(max=TEXT), "level": Int(0, 9)}, required=("type",)),
        Obj({"type": Enum("paragraph"), "style": Str(max=100), "text": Str(max=TEXT), "runs": _runs},
            required=("type",)),
        Obj({"type": Enum("bullet_list"), "items": Arr(Str(max=TEXT), max=2000)}, required=("type", "items")),
        Obj({"type": Enum("numbered_list"), "items": Arr(Str(max=TEXT), max=2000)}, required=("type", "items")),
        Obj({"type": Enum("table"), "header": Arr(Scalar(), max=100),
             "rows": Arr(Arr(Scalar(), max=100), max=5000), "style": Str(max=100),
             "header_bold": Bool()}, required=("type",)),
        Obj({"type": Enum("image"), "path": Path(*IMAGE_EXTS), "width_mm": Num(1, 2000)},
            required=("type", "path")),
        Obj({"type": Enum("page_break")}, required=("type",)),
        Obj({"type": Enum("toc")}, required=("type",)),
    ), max=5000),
}, required=("blocks",))

# --- pptx_create.py / pptx_from_template.py -------------------------------------

_bullet = Union(
    Str(max=TEXT),
    Obj({"text": Str(max=TEXT), "level": Int(0, 8), "bold": Bool(), "italic": Bool(),
         "size": Num(1, 400), "color": Hex6(), "font": Str(max=100), "link": Url()}),
)
_inch = Num(0, 60, desc="inches")

PPTX_CREATE_SPEC = Obj({
    "slide_size": Enum("16:9", "4:3"),
    "slides": Arr(Obj({
        "layout": Enum("title", "title_content", "section", "two_content", "title_only", "blank"),
        "title": Str(max=TEXT),
        "subtitle": Str(max=TEXT),
        "bullets": Arr(_bullet, max=500),
        "background": Hex6(),
        "footer": Str(max=SHORT),
        "slide_number": Bool(),
        "notes": Str(max=TEXT),
        "images": Arr(Obj({"path": Path(*IMAGE_EXTS), "left": _inch, "top": _inch,
                           "width": _inch, "height": _inch}, required=("path",)), max=50),
        "tables": Arr(Obj({"left": _inch, "top": _inch, "width": _inch, "height": _inch,
                           "rows": Arr(Arr(Scalar(), min=1, max=50), min=1, max=500)},
                          required=("rows",)), max=20),
        "shapes": Arr(Obj({"type": Enum("rectangle", "rounded_rectangle", "oval", "diamond",
                                        "right_arrow", "chevron"),
                           "left": _inch, "top": _inch, "width": _inch, "height": _inch,
                           "fill": Hex6(), "text": Str(max=TEXT), "text_color": Hex6()}), max=100),
        "charts": Arr(Obj({"type": Enum("bar", "bar_h", "line", "pie"),
                           "left": _inch, "top": _inch, "width": _inch, "height": _inch,
                           "title": Str(max=SHORT),
                           "categories": Arr(Str(max=SHORT), min=1, max=1000),
                           "series": Map(Arr(Num(), max=1000), max_keys=50)},
                          required=("categories", "series")), max=20),
    }), max=500),
}, required=("slides",))

PPTX_ADD_SLIDES_SPEC = Obj({
    "slides": Arr(Obj({
        "layout": Union(Str(max=200, min=1), Int(0, 100),
                        desc="template layout name (exact) or index"),
        "title": Str(max=TEXT),
        "bullets": Arr(_bullet, max=500),
        "notes": Str(max=TEXT),
    }), max=500),
}, required=("slides",))

PPTX_CHART_DATA_SPEC = Obj({
    "slide": Int(0, 10_000, desc="0-based slide index"),
    "chart": Int(0, 100, desc="0-based chart index on the slide"),
    "categories": Arr(Str(max=SHORT), min=1, max=1000),
    "series": Map(Arr(Num(), max=1000), max_keys=50),
    "ops": Arr(Union(
        Obj({"op": Enum("update_series", "add_series"), "name": Str(max=SHORT, min=1),
             "values": Arr(Num(), max=1000)}, required=("op", "name", "values")),
        Obj({"op": Enum("remove_series"), "name": Str(max=SHORT, min=1)}, required=("op", "name")),
        Obj({"op": Enum("rename_category"), "from": Str(max=SHORT), "to": Str(max=SHORT)},
            required=("op", "from", "to")),
        Obj({"op": Enum("set_title"), "title": Str(max=SHORT)}, required=("op", "title")),
    ), max=100),
})

# --- xlsx_create.py --------------------------------------------------------------

_cell_ref = Str(max=20, min=2, pattern=r"^\$?[A-Za-z]{1,3}\$?[0-9]{1,7}$")
_range = Str(max=200, min=2, pattern=r"^[A-Za-z0-9$:]+( [A-Za-z0-9$:]+)*$", desc="A1-style range")

_cell_obj = Obj({
    "value": Scalar(),
    "type": Enum("date", "datetime"),
    "formula": Str(max=8000, min=1),
    "hyperlink": Url(),
    "note": Union(Str(max=TEXT), Obj({"text": Str(max=TEXT), "author": Str(max=200)})),
    "format": Str(max=200),
    "bold": Bool(), "italic": Bool(),
    "font_size": Num(1, 409),
    "font_color": Hex6(),
    "fill": Hex6(),
    "border": Enum("thin", "medium", "thick"),
    "align": Enum("left", "center", "right"),
    "valign": Enum("top", "center", "bottom"),
    "wrap": Bool(),
})
_cell = Union(Scalar(), _cell_obj)

XLSX_CREATE_SPEC = Obj({
    "full_calc_on_load": Bool(),
    "defined_names": Map(Str(max=2000, min=1), key_pattern=r"^[A-Za-z_][A-Za-z0-9_.]{0,254}$", max_keys=500),
    "sheets": Arr(Obj({
        "name": Str(max=31, min=1, pattern=r"^[^\[\]:*?/\\]+$"),
        "rows": Arr(Arr(_cell, max=16_384), max=100_000),
        "cells": Map(_cell, key_pattern=r"^[A-Za-z]{1,3}[0-9]{1,7}$", max_keys=100_000),
        "column_widths": Map(Num(0, 255), key_pattern=r"^[A-Za-z]{1,3}$", max_keys=16_384),
        "row_heights": Map(Num(0, 409), key_pattern=r"^[0-9]{1,7}$", max_keys=100_000),
        "merges": Arr(_range, max=10_000),
        "freeze_panes": _cell_ref,
        "autofilter": _range,
        "conditional_formats": Arr(Obj({
            "range": _range, "type": Enum("cell_is", "color_scale"),
            "operator": Enum("between", "notBetween", "equal", "notEqual", "greaterThan",
                             "lessThan", "greaterThanOrEqual", "lessThanOrEqual"),
            "formula": Arr(Str(max=2000), min=1, max=2),
            "fill": Hex6(), "start_color": Str(max=8, pattern=r"^[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$"),
            "end_color": Str(max=8, pattern=r"^[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$"),
        }, required=("range",)), max=500),
        "charts": Arr(Obj({
            "type": Enum("bar", "line", "pie"), "title": Str(max=SHORT),
            "anchor": _cell_ref, "data": _range, "categories": _range,
            "titles_from_data": Bool(),
        }, required=("data",)), max=50),
        "validations": Arr(Obj({
            "range": _range,
            "type": Enum("list", "whole", "decimal", "date", "time", "textLength", "custom"),
            "formula1": Str(max=2000, min=1), "allow_blank": Bool(),
        }, required=("range", "formula1")), max=500),
        "tables": Arr(Obj({
            "name": Str(max=255, min=1, pattern=r"^[A-Za-z_][A-Za-z0-9_.]*$"),
            "range": _range, "style": Str(max=100, pattern=r"^[A-Za-z0-9]+$"),
            "row_stripes": Bool(), "column_stripes": Bool(),
        }, required=("name", "range")), max=100),
        "protection": Obj({"password": Str(max=255), "unlock": Arr(_range, max=500)}),
    }), min=1, max=255),
}, required=("sheets",))
