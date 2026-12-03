# Third-party skills

Some bundled agent skills in this directory are ported from [Hermes Agent](https://github.com/NousResearch/hermes-agent) (NousResearch, MIT License).
All of them were modified: Hermes-specific tool and CLI references (himalaya, google-workspace, obsidian, pdf/microsoft-office scripts, `read_file`/`patch`/`write_file`, etc.) were replaced with this system's agent tools, approval requirements for write tools were added, and Hermes-only frontmatter (`platforms`, `metadata.hermes`) was dropped. Each ported `SKILL.md` records its origin in `metadata.source` and has `metadata.modified: "true"`.

Source commit: [`2ce45c365562b052c065ee7dbe6a55faae8f4ff1`](https://github.com/NousResearch/hermes-agent/tree/2ce45c365562b052c065ee7dbe6a55faae8f4ff1) (main, 2026-12-03)

| Skill                      | Original path                                                           | Original author (frontmatter)                                                    | License |
| -------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------- |
| `email-inbox-triage`       | `skills/email/email-inbox-triage/SKILL.md`                              | Ben Barclay (benbarclay), Hermes Agent                                           | MIT     |
| `humanizer`                | `skills/creative/humanizer/SKILL.md`                                    | Siqi Chen (@blader, https://github.com/blader/humanizer), ported by Hermes Agent | MIT     |
| `document-to-action-items` | `skills/productivity/document-to-action-items/SKILL.md`                 | Ben Barclay (benbarclay), Hermes Agent                                           | MIT     |
| `meeting-action-items`     | `skills/productivity/meeting-action-items/SKILL.md`                     | Ben Barclay (benbarclay), Hermes Agent                                           | MIT     |
| `weekly-review-planning`   | `skills/productivity/weekly-review-planning/SKILL.md`                   | Ben Barclay (benbarclay), Hermes Agent                                           | MIT     |
| `microsoft-office`         | `skills/productivity/microsoft-office/` (`SKILL.md`, `references/*.md`) | Nous Research                                                                    | MIT     |
| `pdf`                      | `skills/productivity/pdf/` (`SKILL.md`, `references/*.md`)              | Nous Research                                                                    | MIT     |

Notes:

- `humanizer` is originally from [blader/humanizer](https://github.com/blader/humanizer) v2.5.1 (MIT, Copyright (c) 2025 Siqi Chen), based on [Wikipedia: Signs of AI writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing). Its license file is kept as `humanizer/LICENSE` (copied from `skills/creative/humanizer/LICENSE` at the commit above). The pattern catalog and the full worked example were moved verbatim from `SKILL.md` into `humanizer/references/patterns.md` and `humanizer/references/full-example.md`.
- `microsoft-office` (v2.0.0) and `pdf` (v1.1.0) are documentation ports of the Hermes skills whose scripts are vendored in `services/docrunner/vendor/hermes/` (ADR 033, 037). Each skill directory in Hermes carries its own `LICENSE` (MIT, **Copyright (c) 2026 Nous Research**, differing from the repository-level 2025 notice below); it is copied verbatim as `microsoft-office/LICENSE` and `pdf/LICENSE`. Changes: the Python environment setup and "run `scripts/*.py` in the terminal" instructions were replaced with this system's typed agent tools of the same names (file-volume paths, approval cards, `replaceOriginal`, `office_convert`, `create_document`); tools not exposed here (`docx_validate`, `pdf_form_layout`, `vision_analyze`, Ghostscript) were replaced with re-reading or user review; the OCR sections and `references/ocr-extraction.md` were removed (OCR scripts are AGPL/GPL and not vendored); Korean font notes were added. `pdf/references/nano-pdf-editing.md` is kept with a note that nano-pdf is not available.
- `mail-writing` and `document-writing` are original to this project (MIT, desk-station).

## Hermes Agent license

Copied verbatim from `LICENSE` at the commit above.

```
MIT License

Copyright (c) 2025 Nous Research

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## microsoft-office and pdf license

Copied verbatim from `skills/productivity/microsoft-office/LICENSE` and `skills/productivity/pdf/LICENSE` at the commit above (identical files; also kept as `microsoft-office/LICENSE` and `pdf/LICENSE`).

```
MIT License

Copyright (c) 2026 Nous Research

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## humanizer license

```
MIT License

Copyright (c) 2025 Siqi Chen

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
