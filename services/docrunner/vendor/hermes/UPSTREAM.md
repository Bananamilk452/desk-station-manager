# Vendored: Hermes Agent `microsoft-office` and `pdf` skills

|                |                                                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------------------------ |
| Upstream       | https://github.com/NousResearch/hermes-agent                                                                       |
| Paths          | `skills/productivity/microsoft-office/`, `skills/productivity/pdf/`                                                |
| Commit         | `2ce45c365562b052c065ee7dbe6a55faae8f4ff1` (main, committed 2026-12-03T01:01:41-08:00)                             |
| Vendored on    | 2026-12-03                                                                                                         |
| License        | MIT, Copyright (c) 2026 Nous Research (`microsoft-office/LICENSE`, `pdf/LICENSE`)                                  |
| Skill versions | `microsoft-office` 2.0.0 (SKILL.md front matter)                                                                   |
| Update         | `sh scripts/update-vendor.sh <sha>` (re-downloads, drops the OCR files, re-applies `../local-modifications.patch`) |

Python dependency pins come from the SKILL.md setup block of both skills
(`python-docx==1.2.0 openpyxl==3.1.5 python-pptx==1.0.2 reportlab==5.1.0 pypdf==6.21.4
pdfplumber==0.11.10 pypdfium2==5.14.0`); see `../../requirements.in`.

## Files

Copied byte-for-byte from the commit above (LF line endings), except the files
listed under "Local modifications".

```
microsoft-office/LICENSE
microsoft-office/SKILL.md
microsoft-office/references/{excel,powerpoint,restructuring,revisions-and-comments,word}.md
microsoft-office/scripts/csv_to_xlsx.py
microsoft-office/scripts/docx_comments.py
microsoft-office/scripts/docx_common.py
microsoft-office/scripts/docx_create.py
microsoft-office/scripts/docx_edit.py
microsoft-office/scripts/docx_read.py
microsoft-office/scripts/docx_revisions.py
microsoft-office/scripts/docx_template.py
microsoft-office/scripts/docx_validate.py
microsoft-office/scripts/pptx_create.py
microsoft-office/scripts/pptx_edit.py
microsoft-office/scripts/pptx_from_template.py
microsoft-office/scripts/pptx_read.py
microsoft-office/scripts/pptx_render.py
microsoft-office/scripts/xlsx_create.py
microsoft-office/scripts/xlsx_edit.py
microsoft-office/scripts/xlsx_read.py
microsoft-office/scripts/xlsx_recalc.py
microsoft-office/scripts/xlsx_restructure.py
microsoft-office/scripts/xlsx_to_csv.py
microsoft-office/tests/test_docx_skill.py
microsoft-office/tests/test_powerpoint_skill.py
microsoft-office/tests/test_xlsx_skill.py
pdf/LICENSE
pdf/SKILL.md
pdf/references/{forms,nano-pdf-editing}.md
pdf/scripts/_raster.py
pdf/scripts/pdf_create.py          (modified)
pdf/scripts/pdf_fill_form.py
pdf/scripts/pdf_form_layout.py
pdf/scripts/pdf_make_form.py       (modified)
pdf/scripts/pdf_merge.py
pdf/scripts/pdf_meta.py
pdf/scripts/pdf_page_image.py
pdf/scripts/pdf_read.py            (modified)
pdf/scripts/pdf_secure.py
pdf/scripts/pdf_split.py
pdf/scripts/pdf_stamp.py           (modified)
pdf/scripts/pdf_watermark.py
pdf/scripts/_fonts.py              (local addition, not upstream)
pdf/tests/test_pdf_skill.py
```

## Excluded

| Upstream file                      | Reason                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------- |
| `pdf/scripts/extract_pymupdf.py`   | OCR via `pymupdf` / `pymupdf4llm` - AGPL-3.0                           |
| `pdf/scripts/extract_marker.py`    | OCR via `marker-pdf` - GPL-3.0, model weights under a separate licence |
| `pdf/references/ocr-extraction.md` | Documents only the two OCR scripts above                               |

OCR is out of scope (ADR 033). The vendored `SKILL.md` files are kept verbatim
for reference; the bundled agent skills are rewritten separately (T6.61).

## Local modifications

All of them are in `../local-modifications.patch` (unified diff against the
upstream files, applied by `update-vendor.sh`). Each modified file starts with
a `LOCAL MODIFICATION (desk-station-manager ...)` comment.

1. `pdf/scripts/_fonts.py` (new): registers Pretendard TTF Regular/Bold
   (`$DOCRUNNER_FONT_DIR`, default `/usr/share/fonts/truetype/pretendard`) with
   reportlab, maps `<b>`/`<i>` markup to the Pretendard faces, and sets
   `rl_config.canvas_basefontname` so new canvases start in Pretendard. Falls
   back to Helvetica when the font files are missing.
2. `pdf/scripts/pdf_create.py`: every paragraph style, table cell (header in
   bold) and the page-number footer use Pretendard, so Korean renders.
3. `pdf/scripts/pdf_make_form.py`: static labels and radio captions use
   Pretendard. AcroForm widget values still use reportlab's standard Helvetica
   (acroForm supports only the standard 14 fonts), so Korean _field values_
   do not render in the generated appearance streams.
4. `pdf/scripts/pdf_stamp.py`: default `--font` is Pretendard (accepts
   `Pretendard`, `Pretendard-Bold` in addition to the standard fonts).
5. `pdf/scripts/pdf_read.py`: the `--meta` scanned-page note no longer points
   to the excluded `references/ocr-extraction.md`.

Not modified: no script depends on the Hermes environment bootstrap
(`hermes pm environment` / venv block exists only in SKILL.md; the scripts
just mention `$PY` in their "missing dependency" messages). Output paths are
not forced to scratch inside the scripts; the runner passes paths inside a
per-call temp dir and copies declared outputs to the scratch volume.
