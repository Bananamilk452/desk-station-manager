# PowerPoint (.pptx)

Call the tools as described in "How the tools work here" in `SKILL.md`:
inputs are file-volume paths (`/Docs/deck.pptx`), `output` is the destination
file path, write tools need the user's approval.

Create, inspect, and edit PowerPoint (.pptx) presentations with tools built on
the python-pptx library. Five tools cover deck creation from a JSON spec
(`pptx_create`), structured read-back (`pptx_read`), edits (`pptx_edit`),
template-driven brand decks (`pptx_from_template`), and slide rendering
(`pptx_render`) — no PowerPoint installation required.

## When to Use

- The user asks to build a slide deck, report presentation, or pitch deck.
- You need to extract text, notes, tables, chart data, or images from a
  .pptx someone shared.
- You need to update an existing deck: replace text, refresh or patch
  chart data, swap a logo, duplicate/remove/reorder slides, set
  backgrounds, footers, hyperlinks, or speaker notes.
- You must produce an on-brand deck from a company .pptx template.
- Do NOT use this for .ppt (legacy binary) files — convert them first with
  `office_convert({"input": "/Docs/old.ppt", "output": "/Docs/old.pptx", "format": "pptx"})`.

## Quick Reference

Slide indices are **0-based** everywhere in these tools.

| Task               | Tool call                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| New deck from spec | `pptx_create({"output": "/Docs/deck.pptx", "spec": {"slides": [...]}})`                            |
| 16:9 vs 4:3        | `"slide_size": "16:9"` or `"4:3"` in the spec (default 16:9)                                       |
| Outline as JSON    | `pptx_read({"input": "/Docs/deck.pptx"})` (`mode` defaults to `"outline"`)                         |
| Speaker notes      | `pptx_read({"input": "/Docs/deck.pptx", "mode": "notes"})`                                         |
| Export images      | `pptx_read({"input": "/Docs/deck.pptx", "mode": "images", "outputDir": "/Docs/deck-images"})`      |
| Replace text       | `pptx_edit({..., "replaceText": [["Old Corp", "New Corp"]]})`                                      |
| Replace chart data | `pptx_edit({..., "chartData": {"slide": 2, "chart": 0, "categories": [...], "series": {...}}})`    |
| Patch one series   | same field with `"ops"` (see below)                                                                |
| Swap picture       | `pptx_edit({..., "swapImage": {"slide": 0, "shapeName": "Picture 3", "image": "/Docs/logo.png"}})` |
| Duplicate slide    | `pptx_edit({..., "duplicateSlide": 2})`                                                            |
| Remove slide       | `pptx_edit({..., "removeSlide": 3})`                                                               |
| Reorder slide      | `pptx_edit({..., "moveSlide": {"from": 2, "to": 0}})`                                              |
| Slide background   | `pptx_edit({..., "setBackground": {"slide": 1, "color": "1F2937"}})`                               |
| Hyperlink runs     | `pptx_edit({..., "hyperlink": {"slide": 1, "text": "자세히", "url": "https://example.com"}})`      |
| Slide number on    | `pptx_edit({..., "enableSlideNumber": 1})`                                                         |
| Footer text        | `pptx_edit({..., "setFooter": {"slide": 1, "text": "대외비"}})`                                    |
| Set / append notes | `pptx_edit({..., "setNotes": {"slide": 1, "text": "..."}})` / `"appendNotes"`                      |
| Fill template      | `pptx_from_template({"input": "/Docs/brand.pptx", "output": "/Docs/out.pptx", "values": {...}})`   |
| Render slide PNGs  | `pptx_render({"input": "/Docs/deck.pptx", "outputDir": "/Docs/deck-render"})`                      |

`{...,` stands for `"input": "/Docs/deck.pptx", "output": "/Docs/deck (수정).pptx"`
(or `"replaceOriginal": true` instead of `output`: original to trash, approval +
re-auth). One `pptx_edit` call may combine several edits; they are applied in this
order: replaceText, chartData, swapImage, duplicateSlide, setBackground, hyperlink,
enableSlideNumber, setFooter, setNotes, appendNotes, removeSlide, moveSlide. Only one
of each per call (except `replaceText`, which takes a list of `[old, new]` pairs).

## Procedure

### 1. Create a deck

Call `pptx_create` with the spec inline (`slides` required, optional
`slide_size`). Per slide you can set: `layout` (title, title_content, section,
two_content, title_only, blank; default title_content), `title`, `subtitle`,
`bullets` (strings, or objects with `text`, `level` 0-8, `size` pt, `bold`,
`italic`, `font`, `color` hex, `link` URL for a hyperlink), `background` (solid
hex), `footer` (text; enables the layout's footer placeholder), `slide_number`
(true; enables the layout's slide-number placeholder), `images` (`path` +
`left`/`top`/`width`/`height` in inches), `tables` (`rows` as list-of-lists, plus
position in inches), `shapes` (`type`: rectangle, rounded_rectangle, oval, diamond,
right_arrow, chevron, with `fill` hex + optional `text`, `text_color`), `charts`
(`type`: bar, bar_h, line, pie with `categories` + `series` object, optional
`title` and position), and `notes` (speaker notes).

```
pptx_create({"output": "/Docs/3분기 실적.pptx", "spec": {"slide_size": "16:9", "slides": [
  {"layout": "title", "title": "3분기 실적", "subtitle": "영업팀 · 2026-10"},
  {"layout": "title_content", "title": "요약", "slide_number": true,
   "bullets": ["매출 12% 증가", {"text": "신규 고객 30곳", "level": 1, "bold": true}],
   "notes": "전년 동기 대비 수치를 강조"},
  {"layout": "title_only", "title": "지역별 매출",
   "charts": [{"type": "bar", "left": 1, "top": 1.8, "width": 8, "height": 4.5,
               "categories": ["서울", "부산", "대구"], "series": {"3분기": [120, 80, 45]}}]},
  {"layout": "blank",
   "images": [{"path": "/Docs/logo.png", "left": 0.5, "top": 0.5, "width": 2}],
   "shapes": [{"type": "rounded_rectangle", "left": 3, "top": 3, "width": 4, "height": 1,
               "fill": "4472C4", "text": "감사합니다", "text_color": "FFFFFF"}]}]}})
```

### 2. Read a deck

`pptx_read` (`mode: "outline"`) returns slide size, layout inventory
(`layouts_available`), and per slide: layout name, all shape texts, table cells,
image inventory (filename/ext/bytes), chart categories/series/values, and speaker
notes. Use `mode: "images"` with `outputDir` to save embedded pictures as files
(`slide<N>_img<M>.<ext>`). You cannot view images; describe them from context or
ask the user.

### 3. Edit a deck

`pptx_edit` combines operations in one pass; save to `output` to keep the
original. Text replacement scans slide shapes, table cells, and notes. Image
swap retargets the picture's relationship id so position and size are preserved;
`shapeName` is the PowerPoint shape name (e.g. "Picture 3", visible in
PowerPoint's Selection Pane) — `pptx_read` does not list it, so ask the user if
unknown. Slide removal drops the relationship and the `<p:sldId>` entry; reorder
moves the `<p:sldId>` element within `<p:sldIdLst>` (python-pptx has no public API
for either — the script does the XML-level work). `duplicateSlide` appends an
independent deep copy of slide N: shape XML plus image/media/hyperlink
relationships are cloned and rIds remapped, so editing the copy never touches the
original. Chart slides are refused (see Pitfalls). `setNotes`/`appendNotes` edit
speaker notes; `setBackground`, `hyperlink`, `enableSlideNumber`, and `setFooter`
handle deck polish.

Chart updates use `chartData`. Full replace:
`{"slide": 0, "chart": 0, "categories": [...], "series": {...}}`. For surgical
edits, pass `"ops"` instead — a list of
`{"op": "update_series", "name": ..., "values": [...]}`, `add_series` (same
fields), `{"op": "remove_series", "name": ...}`,
`{"op": "rename_category", "from": ..., "to": ...}`, and
`{"op": "set_title", "title": ...}`. python-pptx can only swap a chart's entire
dataset (`replace_data`), so ops are implemented as read-existing → modify →
replace; any chart data not expressible as categories + numeric series will be
normalized by the round-trip.

```
pptx_edit({"input": "/Docs/3분기 실적.pptx", "output": "/Docs/3분기 실적 (갱신).pptx",
  "replaceText": [["3분기", "4분기"]],
  "chartData": {"slide": 2, "chart": 0, "ops": [{"op": "update_series", "name": "3분기", "values": [130, 85, 50]}]},
  "setNotes": {"slide": 1, "text": "수치는 10월 말 기준"}})
```

### 4. Build from a template

`pptx_from_template` opens a brand .pptx, replaces every `{{token}}` from
`values` across slides/tables/notes, and can append new slides (`addSlides`)
that use the template's own layouts (by layout name or index) so they inherit
the master's fonts and colors. Tip: to start from a template with zero slides,
delete existing ones afterward with `pptx_edit` `removeSlide`.

```
pptx_from_template({"input": "/Docs/양식/브랜드.pptx", "output": "/Docs/고객 제안.pptx",
  "values": {"고객명": "ACME", "date": "2026-12-03"},
  "addSlides": {"slides": [{"layout": "Title and Content", "title": "일정", "bullets": ["1월 착수", "3월 오픈"], "notes": "..."}]}})
```

### 5. Visual verification

`pptx_render` converts the deck to PDF with LibreOffice and splits it into one PNG
per slide (`<prefix>-<N>.png`, default prefix `slide`, `dpi` 36-200, default 100)
in `outputDir`. You cannot inspect the PNGs yourself: verify content and structure
with `pptx_read`, and when visuals matter (overlap, truncated text, colors) give
the user the folder path and ask them to check. LibreOffice substitutes fonts
that aren't installed (Korean → Noto CJK), so renders may differ slightly from
PowerPoint.

## Pitfalls

- **Run splitting**: PowerPoint fragments paragraph text into runs at
  spell-check and edit boundaries. `replaceText` first merges adjacent
  runs whose formatting is identical, so matches split across such runs
  are replaced with formatting fully preserved. Only when a match spans
  _genuinely differently-formatted_ runs is the paragraph rewritten with
  the first run's formatting — verify those slides after replacement.
- **Leading dashes**: texts in `replaceText`, `swapImage.shapeName`,
  `hyperlink.text`, `setFooter`/`setNotes`/`appendNotes` must not start with
  `-` unless they contain a space.
- **Chart slides cannot be duplicated**: each chart relationship embeds a
  separate XLSX workbook part; cloning that graph reliably is not
  supported, so `duplicateSlide` refuses chart slides cleanly instead
  of corrupting the deck. Rebuild the chart on a new slide instead.
  External-hyperlink and image/media rels are carried over; layout and
  notes rels are recreated fresh.
- **Chart ops are a wrapper**: python-pptx replaces the whole dataset;
  `"ops"` round-trips existing plot data through `replace_data`, and
  changing chart _type_ is not possible.
- **Reordering is XML-level**: python-pptx has no supported reorder API.
  `moveSlide` manipulates `<p:sldIdLst>` directly; safe for ordinary
  decks but re-read the deck afterward to confirm.
- **Copying slides between decks is unsupported** — duplication works
  only within one deck, where layouts and masters are shared.
- Footer/slide-number enablement copies the placeholder from the slide's
  layout; on layouts without those placeholders, `setFooter` fails
  with a clear message (add a text shape instead).
- Hyperlinks apply to whole runs; `hyperlink` links every run
  containing the given text on that slide.
- The default python-pptx template is 4:3; `pptx_create` sets 16:9
  unless the spec says otherwise. Custom templates keep their own size.
- Layout indexes vary by template. For brand templates, list layout names
  first: `pptx_read` on the template (`layouts_available`).
- Blank layouts have no title placeholder — `pptx_create` adds a title text
  box when `title` is given.

## Verification

1. After any create/edit, call `pptx_read` on the saved file and check slide
   count, texts, tables, notes, and chart values match intent.
2. `mode: "images"` with an `outputDir` confirms pictures are embedded (check
   the returned `exported` list).
3. Render with `pptx_render` and ask the user to review the PNGs when layout
   matters — this catches overlapping shapes, truncated text, and color problems
   the outline cannot.
