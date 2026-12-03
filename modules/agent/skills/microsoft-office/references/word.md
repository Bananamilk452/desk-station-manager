# Word (.docx)

Call the tools as described in "How the tools work here" in `SKILL.md`:
inputs are file-volume paths (`/Docs/a.docx`), `output` is the destination file
path, write tools need the user's approval.

Create, read, edit, and template Microsoft Word `.docx` files with
python-docx-based tools. They handle text, styles, lists, tables,
images, headers/footers, `{{token}}` templating, tracked changes
(list/accept/reject), comments (list/add/delete), and TOC and page-number
fields. They do not render documents (PDF goes through `office_convert`,
see Converting to PDF in SKILL.md) or edit legacy `.doc` (convert it first).

## When to Use

- The user asks to generate a Word document (report, letter, contract).
- You need the text, outline, styles, or embedded images of a `.docx`.
- You must change an existing `.docx`: replace text, edit table cells,
  insert/delete paragraphs, apply styles, merge fragmented runs.
- You have a `.docx` template with `{{placeholders}}` to fill from data.
- The document has tracked changes to review, accept, or reject.
- You need to read reviewers' comments, or add/delete comments.
- The document needs a table of contents or "Page X of Y" footers.
- Not for: `.doc` (legacy; `office_convert` to docx first), `.odt`, or
  WYSIWYG layout work. For a simple markdown document use `create_document`.

## Quick Reference

| Task                                    | Tool call                                                                                                 |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Create from JSON spec                   | `docx_create({"output": "/Docs/a.docx", "spec": {...}})`                                                  |
| Full text (body+tables+headers/footers) | `docx_read({"input": "/Docs/a.docx", "mode": "text"})` (default mode)                                     |
| Heading outline + table shapes          | `docx_read({"input": "/Docs/a.docx", "mode": "structure"})`                                               |
| Styles actually used                    | `docx_read({"input": "/Docs/a.docx", "mode": "styles"})`                                                  |
| Extract embedded images                 | `docx_read({"input": "/Docs/a.docx", "mode": "images", "outputDir": "/Docs/a-images"})`                   |
| Detect tracked changes/comments         | `docx_read({"input": "/Docs/a.docx", "mode": "revisions"})`                                               |
| Find/replace (formatting kept)          | `docx_edit({..., "op": "replace", "find": "A", "replace": "B"})` (+ `"bodyOnly": true`)                   |
| Set a table cell                        | `docx_edit({..., "op": "set_cell", "table": 0, "row": 1, "col": 2, "text": "X"})`                         |
| Insert paragraph before index N         | `docx_edit({..., "op": "insert", "index": 3, "text": "X", "style": "Normal"})`                            |
| Delete paragraph N                      | `docx_edit({..., "op": "delete", "index": 3})`                                                            |
| Apply style to paragraph N              | `docx_edit({..., "op": "style", "index": 0, "style": "Heading 1"})`                                       |
| Merge equal-format adjacent runs        | `docx_edit({..., "op": "normalize"})`                                                                     |
| Insert TOC field before paragraph N     | `docx_edit({..., "op": "toc", "index": 0})`                                                               |
| "Page X of Y" footer fields             | `docx_edit({..., "op": "page_numbers"})`                                                                  |
| Fill `{{tokens}}`                       | `docx_template({"input": "/Docs/tpl.docx", "output": "/Docs/out.docx", "values": {...}, "strict": true})` |
| List revisions (id/author/date/text)    | `docx_revisions({"input": "/Docs/a.docx", "op": "list"})`                                                 |
| Accept / reject all revisions           | `docx_revisions({"input": ..., "op": "accept_all", "output": ...})` (or `"reject_all"`)                   |
| Accept / reject one revision            | `docx_revisions({"input": ..., "op": "accept", "id": "3", "output": ...})` (or `"reject"`)                |
| List comments (+anchored text)          | `docx_comments({"input": "/Docs/a.docx", "op": "list"})`                                                  |
| Add comment anchored to text            | `docx_comments({..., "op": "add", "target": "phrase", "text": "note", "author": "You", "output": ...})`   |
| Delete comment by id                    | `docx_comments({..., "op": "delete", "id": "0", "output": ...})`                                          |

`{...,` stands for `"input": "/Docs/a.docx", "output": "/Docs/a (수정).docx"`. Every
`docx_edit` call takes exactly one `op`; fields that belong to another op are
rejected. Revision and comment `id` values are digit strings (`"3"`). Edit tools
accept `"replaceOriginal": true` instead of `output` (original to trash; approval +
re-auth).

## Procedure

1. **Create.** Call `docx_create` with the spec inline. The spec supports:
   `page` (`width_mm`, `height_mm`, `margins_mm` with `top`/`bottom`/`left`/`right`),
   `header`/`footer` strings, `footer_page_numbers` (adds a "Page X of Y" field
   footer), `styles` (custom paragraph styles: `name`, `base`, `font`, `size_pt`,
   `bold`/`italic`, hex `color` like `"1F4E79"`), and `blocks` (required):
   `heading` (`text`, `level` 0-9), `paragraph` (either `text` or a `runs` list where
   each run may set `bold`/`italic`/`underline`; optional `style`), `bullet_list` and
   `numbered_list` (`items`), `table` (`header` row rendered bold, `rows`, optional
   built-in table `style` such as `Table Grid`, `header_bold`), `image` (`path` as a
   file-volume path, optional `width_mm`), `toc` (Table of Contents field), and
   `page_break`.

   ```
   docx_create({"output": "/Docs/제안서.docx", "spec": {
     "page": {"width_mm": 210, "height_mm": 297, "margins_mm": {"top": 25, "bottom": 25, "left": 20, "right": 20}},
     "header": "주식회사 예시", "footer_page_numbers": true,
     "styles": [{"name": "Note", "base": "Normal", "size_pt": 9, "italic": true, "color": "666666"}],
     "blocks": [
       {"type": "heading", "text": "사업 제안서", "level": 0},
       {"type": "toc"},
       {"type": "page_break"},
       {"type": "heading", "text": "1. 개요", "level": 1},
       {"type": "paragraph", "text": "본 문서는 ..."},
       {"type": "bullet_list", "items": ["목표", "일정", "예산"]},
       {"type": "table", "header": ["단계", "기간"], "rows": [["설계", "2주"], ["구현", "6주"]], "style": "Table Grid"},
       {"type": "image", "path": "/Docs/diagram.png", "width_mm": 120},
       {"type": "paragraph", "style": "Note", "text": "* 금액은 부가세 별도"}]}})
   ```

2. **Read.** Use `docx_read` with one `mode`. `text` returns body paragraphs,
   all table cell text, and header/footer text as JSON. `structure` returns the
   heading outline (with paragraph `index`) plus paragraph/table/section counts.
   `images` copies every file under `word/media/` into `outputDir`.
3. **Edit.** Use `docx_edit`. `replace` walks body, tables (nested included),
   headers and footers, and preserves run formatting; add `"bodyOnly": true` to
   skip headers/footers. Save to `output` to keep the original. Paragraph indices
   for `insert`/`delete`/`style`/`toc` refer to `structure`/`text` body order. Run
   `normalize` first on documents that came out of heavy Word editing — it merges
   adjacent runs with identical formatting so later find-replace matches reliably.
4. **Review revisions.** `docx_revisions` with `op: "list"` reports every `w:ins`
   and `w:del` (id, author, date, affected text) anywhere in body, tables, headers,
   or footers. `accept_all` / `reject_all` resolve them in bulk; `accept`/`reject`
   with `id` handles a single revision. Accept keeps insertions and drops deleted
   text; reject does the reverse.
5. **Comments.** `docx_comments` with `op: "list"` returns each comment's id,
   author, date, body text, and the document text it is anchored to. `op: "add"`
   with `target` anchors a new comment to the first occurrence of that phrase
   (runs are split as needed; formatting is preserved). `op: "delete"` with `id`
   removes the comment and its markers without touching document text.
6. **Template.** Put `{{name}}`-style tokens in the document (token names:
   letters, digits, `_ . -`). Call `docx_template` with a `values` object of
   strings. Use `"strict": true` to fail when tokens remain unfilled; the JSON
   output lists `filled` counts and `unfilled_tokens` either way.

   ```
   docx_template({"input": "/Docs/양식/계약서.docx", "output": "/Docs/계약서-ACME.docx",
     "values": {"client_name": "ACME 주식회사", "start_date": "2026-01-05"}, "strict": true})
   ```

7. **Verify** (always): re-read the output with `mode: "text"` or `"structure"`,
   and re-list revisions/comments after revision or comment surgery.

## Pitfalls

- **Tokens split across runs.** Word often fragments text into several
  runs. The replace helpers collapse matched runs (replacement inherits
  the first run's formatting); running `docx_edit` `normalize` first
  reduces fragmentation for all later edits.
- **Revision coverage.** `docx_revisions` resolves run-level insertions and
  deletions (the overwhelming majority). Paragraph-mark and table-row
  revisions, format-change records, and moves are detected by
  `docx_read` `mode: "revisions"` but not auto-resolved — see
  `references/revisions-and-comments.md` and hand those to Word.
- **Comment threading.** Replies and "resolved" status live in
  `commentsExtended.xml`, which these tools ignore; comments they add are
  plain top-level comments.
- **Field results are computed by Word.** `toc`, `page_numbers`, and the
  `toc`/`footer_page_numbers` spec options write _field codes_.
  Word/LibreOffice populates the actual entries and numbers when the
  file is opened (Word may prompt to update fields); python-docx never
  computes them, so placeholder text shows until then.
- **No package validator here.** Hermes' `docx_validate.py` is not exposed as a
  tool. Re-reading with `docx_read` catches most problems; if Word reports a
  damaged file, say so rather than guessing.
- **Style names must exist.** Applying a style that isn't defined in the
  document fails. Built-ins like `Heading 1`, `List Bullet`, `List Number`,
  `Table Grid` exist in the default template; custom styles must be declared
  in the create spec first. Check `mode: "styles"` for existing documents.
- **Numbered lists restart.** `List Number` relies on Word's default
  numbering; separate lists in one document may continue numbering
  instead of restarting. Warn users needing precise multi-list numbering.
- **Cell writes replace formatting.** `set_cell` uses `cell.text = ...`,
  which resets runs in that cell to plain formatting.
- **Fonts.** `.docx` files don't embed fonts; Korean text displays with the
  viewer's fonts (and with Noto CJK after `office_convert` to PDF). A `font` in
  `styles` only applies where that font is installed.

## Verification

- After create/edit/template, call `docx_read` with `mode: "text"` on the saved
  file and check the expected strings appear (and old strings are gone).
- After accept/reject, `docx_revisions` `op: "list"` should return no revisions
  (or only the ids you intentionally left); after comment surgery,
  `docx_comments` `op: "list"` should reflect the change and `mode: "text"`
  output must be unchanged.
- For templates use `"strict": true`, or check `unfilled_tokens` is empty.
- Structure checks: `mode: "structure"` should show the expected heading
  outline and table shapes; `mode: "styles"` confirms custom styles applied.
