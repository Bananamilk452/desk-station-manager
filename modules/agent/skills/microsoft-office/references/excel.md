# Excel (.xlsx, .csv)

Call the tools as described in "How the tools work here" in `SKILL.md`:
inputs are file-volume paths (`/Docs/report.xlsx`), `output` is the destination
file path, write tools need the user's approval.

Work with Excel .xlsx workbooks through tools built on openpyxl: build styled
multi-sheet workbooks with formulas and charts, inspect or dump existing
files, edit cells and structure, and convert to/from CSV. All tools return
JSON (except `xlsx_read` `mode: "csv"`, which returns CSV text) and use
explicit UTF-8 unless you pass another `encoding`.

## When to Use

- Creating .xlsx reports: multiple sheets, number formats, styling,
  merged cells, freeze panes, autofilter, conditional formatting,
  charts, data-validation dropdowns, native Excel tables, defined
  names, hyperlinks, cell notes, sheet protection.
- Reading a workbook: sheet inventory, dumping data as JSON or CSV,
  listing formulas vs cached values, notes, defined names, tables.
- Editing existing files: set cells, append rows, insert/delete
  rows/columns (reference-aware via `xlsx_restructure`),
  copy/rename sheets, tables, names, notes, protection.
- Recalculating formulas headlessly via LibreOffice (`xlsx_recalc`).
- CSV interop with type inference and non-UTF-8 encodings (e.g. `cp949`).
- Not for the legacy .xls binary format (convert first:
  `office_convert({"input": "/Docs/old.xls", "output": "/Docs/old.xlsx", "format": "xlsx"})`).

## Quick Reference

`{...,` stands for `"input": "/Docs/f.xlsx", "output": "/Docs/f (수정).xlsx"` (or
`"replaceOriginal": true` instead of `output`: original to trash, approval + re-auth).

| Task                               | Tool call                                                                                                                |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Create workbook from spec          | `xlsx_create({"output": "/Docs/out.xlsx", "spec": {"sheets": [...]}})`                                                   |
| Sheet names + dimensions           | `xlsx_read({"input": "/Docs/f.xlsx"})` (`mode` defaults to `"sheets"`)                                                   |
| Dump sheet as JSON                 | `xlsx_read({"input": "/Docs/f.xlsx", "mode": "json", "sheet": "Data"})`                                                  |
| Dump sheet as CSV text             | `xlsx_read({"input": "/Docs/f.xlsx", "mode": "csv", "sheet": "Data"})`                                                   |
| List formulas + cached values      | `xlsx_read({"input": "/Docs/f.xlsx", "mode": "formulas"})`                                                               |
| Cached results instead of formulas | add `"dataOnly": true` to `xlsx_read` / `xlsx_to_csv`                                                                    |
| Set a cell / formula               | `xlsx_edit({..., "sheet": "Data", "set": [{"cell": "A1", "value": "=SUM(B:B)"}]})`                                       |
| Append a row                       | `xlsx_edit({..., "append": [[1, "x", true]]})`                                                                           |
| Insert 2 rows, refs NOT shifted    | `xlsx_edit({..., "insertRows": [{"index": 3, "count": 2}]})`                                                             |
| Insert 2 rows, refs shifted        | `xlsx_restructure({..., "op": "insert_rows", "index": 3, "count": 2})`                                                   |
| Delete a column, refs shifted      | `xlsx_restructure({..., "op": "delete_cols", "index": "B"})`                                                             |
| Create a native table              | `xlsx_edit({..., "addTable": [{"name": "Sales", "range": "A1:C9", "style": "TableStyleMedium9"}]})`                      |
| Append inside a table              | `xlsx_edit({..., "tableAppend": [{"name": "Sales", "row": ["West", 5]}]})`                                               |
| List tables                        | `xlsx_read` `mode: "sheets"` (each sheet lists its `tables`)                                                             |
| Defined names                      | `"defineName": [{"name": "Rates", "ref": "'Data'!$B$2:$B$9"}]` / `"deleteName": ["Rates"]` / `xlsx_read` `mode: "names"` |
| Hyperlink                          | `"hyperlink": [{"cell": "A1", "url": "https://example.com", "text": "Docs"}]`                                            |
| Cell note                          | `"note": [{"cell": "B2", "text": "Check this", "author": "Reviewer"}]` / `"clearNote": ["B2"]`; read via `mode: "notes"` |
| Protect sheet (see Pitfalls)       | `"protect": {"password": "...", "unlock": ["B2:B9"]}`                                                                    |
| Recalculate via LibreOffice        | `xlsx_recalc({"input": "/Docs/f.xlsx", "output": "/Docs/f (계산).xlsx"})`                                                |
| Copy / rename sheet                | `"copySheet": [{"from": "Src", "to": "New"}]`, `"renameSheet": [{"from": "Old", "to": "New"}]`                           |
| Force recalc on open               | `xlsx_edit({..., "recalc": true})`                                                                                       |
| CSV -> styled xlsx                 | `csv_to_xlsx({"input": "/Docs/in.csv", "output": "/Docs/out.xlsx", "encoding": "cp949"})`                                |
| xlsx -> CSV                        | `xlsx_to_csv({"input": "/Docs/f.xlsx", "output": "/Docs/out.csv", "sheet": "Data", "encoding": "utf-8-sig"})`            |

`xlsx_edit` needs at least one edit field; `sheet` selects the sheet (default:
active sheet). Rows/columns are 1-based. `csv_to_xlsx` also takes `sheetName`,
`delimiter` (`","`, `";"`, `"\t"`, `"|"`), `noInfer` (keep everything as text) and
`plain` (no header styling); `xlsx_to_csv` takes `delimiter` and `dataOnly`.

## Procedure

1. **Create**: call `xlsx_create` with the spec inline. Each sheet (`name` ≤31
   chars) supports `rows` (scalars or styled cell objects), sparse `cells`
   overrides keyed by A1 address, `column_widths` (`{"A": 22}`), `row_heights`
   (`{"1": 24}`), `merges`, `freeze_panes`, `autofilter`, `conditional_formats`
   (`cell_is` rules with `operator`/`formula`/`fill`, and `color_scale` with
   optional `start_color`/`end_color`), `charts` (bar/line/pie from cell ranges:
   `data`, `categories`, `anchor`, `title`, `titles_from_data`), `validations`
   (`range`, `type` such as `list`, `formula1`), `tables` (native Excel tables with
   `name`, `range`, `style`), and `protection`. Workbook-level `defined_names`
   maps names to refs. Cell objects take `value`, `type` (`date`/`datetime`),
   `formula`, `hyperlink`, `note`, `format`, `bold`, `italic`, `font_size`,
   `font_color`, `fill`, `border` (thin/medium/thick), `align`, `valign`, `wrap`.
   Typed values: JSON numbers/bools pass through; dates use
   `{"value": "2026-01-31", "type": "date"}`. Number formats are Excel format
   strings: currency `"#,##0\"원\""` or `"$#,##0.00"`, percent `"0.0%"`, date
   `"yyyy-mm-dd"`.

   ```
   xlsx_create({"output": "/Docs/매출 보고.xlsx", "spec": {"full_calc_on_load": true, "sheets": [{
     "name": "Data",
     "rows": [[{"value": "지역", "bold": true, "fill": "DDEBF7"}, {"value": "매출", "bold": true, "fill": "DDEBF7"}, {"value": "기준일", "bold": true, "fill": "DDEBF7"}],
              ["서울", 1200000, {"value": "2026-11-30", "type": "date", "format": "yyyy-mm-dd"}],
              ["부산", 800000, {"value": "2026-11-30", "type": "date", "format": "yyyy-mm-dd"}],
              ["합계", {"formula": "SUM(B2:B3)", "bold": true, "format": "#,##0"}, null]],
     "cells": {"B2": {"value": 1200000, "format": "#,##0"}, "B3": {"value": 800000, "format": "#,##0"}},
     "column_widths": {"A": 14, "B": 16, "C": 14},
     "freeze_panes": "A2", "autofilter": "A1:C3",
     "conditional_formats": [{"range": "B2:B3", "type": "cell_is", "operator": "greaterThan", "formula": ["1000000"], "fill": "C6EFCE"}],
     "charts": [{"type": "bar", "title": "지역별 매출", "anchor": "E2", "data": "B1:B3", "categories": "A2:A3", "titles_from_data": true}],
     "validations": [{"range": "A2:A3", "type": "list", "formula1": "\"서울,부산,대구\""}]}]}})
   ```

2. **Formulas**: set with `"formula": "SUM(B2:B9)"` in the spec or
   `"set": [{"cell": "C1", "value": "=SUM(A:A)"}]` in `xlsx_edit` (a `set` value is
   type-inferred: int, float, true/false, ISO date, `=...` formula, else text).
   When writing formulas, add `"full_calc_on_load": true` (spec) or `"recalc": true`
   (editor); this sets the workbook's `fullCalcOnLoad` flag so Excel/LibreOffice
   recompute everything on open. openpyxl itself NEVER evaluates formulas.
3. **Read**: `mode: "sheets"` for inventory (names, dimensions, merged
   ranges, chart count, tables, protection, defined names),
   `"json"`/`"csv"` for data, `"formulas"` to pair each formula string with its
   cached result, `"notes"` for cell comments, `"names"` for defined names. Cached
   results exist only if the file was last saved by a real spreadsheet app;
   files fresh from openpyxl return `null` there. To materialize results
   headlessly run `xlsx_recalc` (uses LibreOffice), then read the saved copy with
   `"dataOnly": true`.
4. **Edit**: `xlsx_edit` applies renames/copies first, then structural row/column
   changes, then `set`/`append`, then tables, names, hyperlinks, notes,
   protection, and the recalc flag. It saves to `output`, keeping the original.
5. **Restructure**: for insert/delete on sheets that have formulas,
   merges, tables, or filters, use `xlsx_restructure` instead of
   `xlsx_edit`. It rewrites formula references on ALL sheets
   (absolute `$` refs, ranges, cross-sheet refs), shifts merges,
   autofilter, freeze panes, validation and conditional-format
   ranges, table refs, defined names, and row/column dimensions, then
   returns a JSON report including a `not_shifted` list. One `op` per call
   (`insert_rows`, `delete_rows`, `insert_cols`, `delete_cols`; `index` is a
   1-based number, or a column letter for `*_cols`; `count` default 1). Rules and
   limits: `references/restructuring.md`.
6. **CSV interop**: `csv_to_xlsx` infers int/float/bool/ISO-date per cell and
   styles the header row; `xlsx_to_csv` writes ISO dates and blank strings for
   empty cells. Both default to UTF-8 and accept `encoding` (`utf-8-sig` for an
   Excel-friendly BOM, `cp949`/`euc-kr` for Korean Windows exports, `cp1252` for
   legacy Western exports).

## Pitfalls

- **openpyxl does not calculate.** Formula results are available only
  with `dataOnly` and only when the file was previously saved by
  Excel/LibreOffice (or by `xlsx_recalc`). Otherwise you get `null`.
- **`xlsx_edit` insert/delete does not shift references** (raw
  openpyxl behavior). Use `xlsx_restructure`, which does — but even
  it cannot move chart anchors, images, or conditional-format RULE
  formulas; read its JSON report's `not_shifted` list and
  `references/restructuring.md`.
- **Sheet protection is NOT security.** `protect` sets the standard
  xlsx sheet-protection hash: it signals "don't edit this" to
  well-behaved apps and nothing more. Anyone can strip it by editing
  the zip's XML or unchecking it in LibreOffice. Never rely on it for
  confidentiality or integrity; it does not encrypt anything. Tell the user
  so, and do not reuse a real password for it.
- **Loading strips charts/images**: openpyxl does not round-trip
  charts, so editing a charted workbook and saving drops the charts.
  Re-add charts after editing, or avoid re-saving charted files. Warn the user
  before editing a workbook whose `sheets` inventory shows charts.
- **CSV locale traps**: pass explicit encodings and remember European CSVs
  often use `;` delimiters and decimal commas — use `"delimiter": ";"` and
  expect strings like `"12,5"` to stay strings.
- **Dates are datetimes**: Excel stores dates as serial numbers;
  dumps here emit ISO strings.
- `hyperlink.url` and `note.text` in `xlsx_edit` must not contain `|`.
- Sheet names are capped at 31 chars and reject `[ ] : * ? / \`.

## Verification

- After creating: `xlsx_read` (`mode: "sheets"`) and confirm sheet names,
  dimensions, merged ranges, and chart counts match intent.
- Dump data with `mode: "json"` and compare against the source values.
- After edits: re-dump the touched range; if formulas were written,
  confirm `mode: "formulas"` lists them and that `recalc` was applied.
- After `xlsx_restructure`: read its JSON report, then re-run
  `mode: "formulas"` and `"sheets"` to confirm references and ranges landed
  where expected.
- For a full visual check, convert with
  `office_convert({"input": "/Docs/out.xlsx", "output": "/Docs/out.pdf", "format": "pdf"})`
  and read it back with `pdf_read`.
