# Building Fillable Forms: spec format and workflow

The same JSON spec drives Hermes' `pdf_form_layout.py` (design lint, not exposed
as a tool here — apply its rules yourself, below) and the `pdf_make_form` tool
(AcroForm build). Coordinates are PDF points, origin at the bottom-left of the
page (1 pt = 1/72 inch; A4 is 595.27 x 841.89, letter is 612 x 792).

## Spec shape

```
pdf_make_form({"output": "/Docs/신청서.pdf", "spec": {
  "title": "Example Intake Form",
  "author": "example-author",
  "page_size": "A4",
  "page_count": 1,
  "fields": [
    {"name": "surname", "type": "text", "page": 1,
     "label": "성명", "label_box": [72, 700, 150, 714],
     "entry_box": [160, 696, 400, 716],
     "value": "", "tooltip": "Family name"},

    {"name": "agree", "type": "checkbox", "page": 1,
     "label": "동의합니다", "label_box": [72, 660, 150, 674],
     "entry_box": [160, 658, 176, 674], "checked": false},

    {"name": "color", "type": "radio", "page": 1,
     "label": "Color", "label_box": [72, 620, 150, 634],
     "entry_box": [160, 616, 400, 636],
     "options": ["red", "blue"], "value": "blue"},

    {"name": "size", "type": "dropdown", "page": 1,
     "label": "Size", "label_box": [72, 580, 150, 594],
     "entry_box": [160, 576, 300, 596],
     "options": ["small", "large"], "value": "small"}
  ]}})
```

- `page_size`: `"A4"`, `"letter"`, or `[width, height]` in points.
- `page_count`: optional; extended automatically to the highest field page.
- Boxes are `[x0, y0, x1, y1]` with `x0 < x1`, `y0 < y1`. `name` and `entry_box`
  are required; `type` defaults to text. Optional `label_size` (pt).
- `label` is drawn as static text near `label_box`; omit it (and
  `label_box`) for unlabeled fields. Labels render Korean (Pretendard).
- `radio`: the buttons are laid out left-to-right inside `entry_box`,
  one slot per option, each with a small static caption. `value`
  pre-selects an option by its export name.
- `dropdown` maps to an AcroForm choice (combo) field.
- **Korean values**: field `value`s and `options` use reportlab's standard
  Helvetica in the widget appearance, so Korean values do not render (the data is
  still stored). Use Latin export names/values where the user needs to see them.

## Field types → what `pdf_read` `mode: "fields"` reports

| Spec type | /FT             | value format after fill  |
| --------- | --------------- | ------------------------ |
| text      | /Tx (`text`)    | the string               |
| checkbox  | /Btn (`button`) | `/Yes` or `/Off`         |
| radio     | /Btn (`button`) | `/<export>`, e.g. `/red` |
| dropdown  | /Ch (`choice`)  | the option string        |

When filling with `pdf_fill_form`, checkboxes accept `true`/`false`;
radio values need the leading slash (`"/red"`); dropdown values are the
plain option string:

```
pdf_fill_form({"input": "/Docs/신청서.pdf", "output": "/Docs/신청서 (작성).pdf",
  "fields": {"surname": "Kim", "agree": true, "color": "/red", "size": "large"}})
```

## Layout rules (check before building)

Per field, on its declared page:

- boxes must be well-formed and inside the page bounds;
- entry boxes must be at least 8x8 pt (12 pt tall for text/dropdown);
- no two entry boxes on the same page may overlap;
- a label must sit within 150 pt of its entry box and must not overlap it.

Check every field against these rules before calling `pdf_make_form` — fixing
numbers in JSON is cheaper than debugging a rendered PDF.

## Visual review loop

Hermes draws an overlay PNG (red entry boxes, blue label boxes) with
`pdf_form_layout.py`; that is not available here and you cannot view images.
Instead build the form, export the page with
`pdf_page_image({"input": "/Docs/신청서.pdf", "pages": "1", "outputDir": "/Docs/신청서-미리보기"})`,
and ask the user to check for collisions, alignment, and stray labels.

## Radio-group quirks (reportlab + pypdf)

- reportlab requires at least two `radio()` calls per group; a
  single-option radio group produces a broken field.
- Pre-selecting is done at build time via `"value"`; changing selection
  later via `pdf_fill_form` needs the slashed export name (`"/red"`).
- Some viewers render reportlab radio appearances inconsistently after a
  pypdf fill; verify with `mode: "fields"` (data truth) plus a rendered page
  image reviewed by the user (visual truth) rather than either alone.
- Flattening radio groups is the least reliable flatten case — have the user
  check the output image before shipping.
