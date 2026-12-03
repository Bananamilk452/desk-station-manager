# 033. 문서 실행기(docrunner): Hermes `microsoft-office`/`pdf` 스킬 스크립트를 격리 컨테이너에서 타입 도구로 실행

- 상태: 제안
- 날짜: 2026-12-03
- 관련: SPEC 7.10.1, 7.10.4, 8, TASK R18, R20, T6.34, T6.35, T6.56~T6.61, ADR 029(문서 생성 부분 대체), 030

## 배경

ADR 029는 문서 생성을 TypeScript(`docx` + `pdfmake`, `packages/docgen`)로 직접 만들기로 했다. 사용자는 Hermes Agent가 실제로 쓰는
**문서 수정, DOCX 생성, PDF 읽기 같은 스크립트형 스킬**을 가져오기를 원했고, 다음을 정했다 (2026-12-03, `docs/decisions.md`).

- 실행 방식: **전용 문서 실행기 컨테이너**
- 범위: **Word(docx), PDF 기본, Excel·PowerPoint**. PDF OCR은 넣지 않는다.

Hermes에서는 에이전트가 범용 `terminal` 도구로 스크립트를 돌린다. 이 레포에서 터미널 명령은 `destructive`(승인 + 재인증)이므로
PDF 하나 읽을 때마다 재인증을 요구하게 된다. 또한 gateway는 임의 프로세스를 띄우지 않는다 (ADR 031과 같은 원칙).

## 조사 결과 (R20, 2026-12-03)

Hermes Agent `skills/productivity/` (main 브랜치, 2026-12-03 확인). 두 스킬 모두 디렉터리에 `LICENSE`(MIT)가 있다.

- **`microsoft-office`** (v2.0.0, author Nous Research, MIT): python-docx/python-pptx/openpyxl 기반 CLI 21개 + 테스트 3개.
  - Word: `docx_create`, `docx_read`, `docx_edit`, `docx_template`(`{{token}}`), `docx_comments`, `docx_revisions`(변경 추적), `docx_validate`, `docx_common`(공용)
  - PowerPoint: `pptx_create`, `pptx_read`, `pptx_edit`, `pptx_from_template`, `pptx_render`(슬라이드 PNG, **LibreOffice 필요**)
  - Excel: `xlsx_create`, `xlsx_read`, `xlsx_edit`, `xlsx_restructure`, `xlsx_recalc`(수식 재계산, **LibreOffice `soffice` 필요**), `csv_to_xlsx`, `xlsx_to_csv`
  - `references/`: `word.md`, `powerpoint.md`, `excel.md`, `revisions-and-comments.md`, `restructuring.md`
  - SKILL.md는 Python 환경을 잡는 셸 블록(`hermes pm environment` 또는 venv 생성)을 쓴다 → 이 레포에서는 이미지에 미리 설치하므로 필요 없다.
- **`pdf`** (MIT): 스크립트 16개 + 테스트.
  - `pdf_read`, `pdf_meta`, `pdf_create`(reportlab), `pdf_merge`, `pdf_split`, `pdf_fill_form`, `pdf_make_form`, `pdf_form_layout`, `pdf_stamp`, `pdf_watermark`,
    `pdf_secure`, `pdf_page_image`, `_raster`(공용)
  - OCR: `extract_pymupdf`(`pymupdf`, `pymupdf4llm` → **AGPL-3.0**), `extract_marker`(marker → **GPL-3.0**, 모델 가중치 별도 라이선스) → **가져오지 않는다**.
  - `references/`: `forms.md`, `ocr-extraction.md`, `nano-pdf-editing.md`
- Hermes가 고정한 의존성과 PyPI 상태 (2026-12-03):

  | 패키지      | Hermes 고정 | 최신              | 라이선스                |
  | ----------- | ----------- | ----------------- | ----------------------- |
  | python-docx | 1.2.0       | 1.2.0 (2025-06)   | MIT                     |
  | python-pptx | 1.0.2       | 1.0.2 (2024-08)   | MIT                     |
  | openpyxl    | 3.1.5       | 3.1.5 (2024-06)   | MIT                     |
  | reportlab   | 5.1.0       | 5.1.3 (2026-12)   | BSD                     |
  | pypdf       | 6.21.4      | 7.2.0 (2026-11)   | BSD-3-Clause            |
  | pdfplumber  | 0.11.10     | 0.11.11 (2026-11) | MIT                     |
  | pypdfium2   | 5.14.0      | 5.15.2 (2026-11)  | BSD-3-Clause/Apache-2.0 |
  | lxml        | (간접)      | 6.2.1 (2026-11)   | BSD-3-Clause            |

  python-pptx/openpyxl은 2024년 이후 릴리스가 없지만 형식이 안정적이고 널리 쓰인다. LibreOffice는 MPL-2.0.

- reportlab은 기본 글꼴(Helvetica 등)에 한글이 없다. TTF를 `TTFont`로 등록해야 하고 **CFF 기반 OTF는 지원하지 않는다** → Pretendard **TTF**(`pretendard` 패키지의 `static/alternative/*.ttf`)를 쓴다.
  LibreOffice 렌더링(pptx PNG, docx→pdf 변환)도 한글 글꼴이 이미지에 설치되어 있어야 한다. 실제 렌더링 확인은 구현 시 `[확인 필요]`.

## 결정

### 1. `services/docrunner` 컨테이너

- 베이스: Python 3.12 slim (정확한 태그/다이제스트 고정). 의존성은 위 표의 **Hermes 고정 버전 그대로** `requirements.txt`에 고정(해시 포함)한다.
  Hermes 테스트가 그 버전으로 통과하기 때문이다. 버전을 올릴 때는 테스트를 돌리고 PR에 적는다.
- LibreOffice(headless, writer/calc/impress만) + 글꼴(Pretendard TTF, Noto Sans CJK KR). 이미지가 수백 MB 커지는 것은 받아들인다(사용자 결정: Excel·PowerPoint 포함).
- **네트워크**: 새 내부 네트워크 `docs`(`internal: true`, 외부로 나가는 길 없음)에 gateway와 docrunner만 붙인다.
- **파일**: files 볼륨을 **읽기 전용**으로 마운트하고, 출력은 gateway와 공유하는 scratch 볼륨 `docrunner-scratch`에만 쓴다.
  docrunner는 사용자 파일을 직접 바꾸지 못한다. 결과를 files에 반영(새 파일 저장 또는 교체)하는 것은 gateway가 한다(이름 충돌 규칙 T2.8, 휴지통, 검색 인덱스 알림, 감사 로그).
- 비root 사용자, 읽기 전용 루트 파일시스템(+ tmpfs), `cap_drop: ALL`, `no-new-privileges`, compose 메모리/CPU/pids 제한.

### 2. 실행기 API

- 작은 HTTP 서버(내부 전용). 인증은 내부 토큰(최초 기동 시 생성, 암호화 저장, 상수 시간 비교).
- `POST /run { tool, args, inputs[], jobId }` → `{ ok, stdoutJson, outputs[] }`. `tool`은 **허용 목록**(아래 표)에 있는 이름만 받는다.
  각 도구는 스크립트 경로와 **인자 배열 생성 함수**로 정의하고, `subprocess`를 셸 없이(`shell=False`) 실행한다. 임의 명령/스크립트 경로는 받지 않는다.
- 입력 파일 경로는 gateway가 files 경로 검증(T2.1)으로 정규화한 상대 경로만 넘기고, 실행기도 `/data/files` 하위인지, 심볼릭 링크가 아닌지 다시 확인한다(심층 방어).
- 호출마다 임시 작업 디렉터리, 시간 제한(기본 60초, LibreOffice 120초), 출력 크기/파일 수 제한. stdout(JSON)/stderr는 크기를 잘라 돌려주고 경로 외 정보는 남기지 않는다.
- LibreOffice는 호출마다 별도 사용자 프로필(`-env:UserInstallation`)로 띄우고, **매크로 실행을 막는다**(매크로 보안 최고 수준, 문서 매크로 비활성). 메일 첨부 같은 외부 문서를 다루기 때문이다.
- 작업은 gateway 작업 큐에서 부른다(동시 실행 수 제한). 진행/결과는 기존 job + SSE 방식.

### 3. 에이전트 도구 (gateway가 등록, 위험도는 이 레포 기준)

| 도구                                                                                                            | 스크립트                   | 위험도                                            | 비고                                                                                            |
| --------------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `docx_read`, `pptx_read`, `xlsx_read`, `pdf_read`, `pdf_meta`                                                   | 같은 이름                  | read                                              | 결과 untrusted, 텍스트 크기 제한                                                                |
| `xlsx_to_csv`, `pdf_page_image`                                                                                 | 같은 이름                  | read                                              | 출력은 scratch, 필요하면 사용자에게 링크로                                                      |
| `docx_create`, `docx_template`, `pptx_create`, `pptx_from_template`, `xlsx_create`, `csv_to_xlsx`, `pdf_create` | 같은 이름                  | write                                             | **새 파일**만. 미리보기: 대상 경로, 요약(제목/섹션/시트/슬라이드 수)                            |
| `pdf_merge`, `pdf_split`, `pdf_watermark`, `pdf_stamp`, `pdf_make_form`, `pdf_fill_form`, `pptx_render`         | 같은 이름                  | write                                             | 결과는 새 파일                                                                                  |
| `docx_edit`, `docx_comments`, `docx_revisions`, `pptx_edit`, `xlsx_edit`, `xlsx_restructure`, `xlsx_recalc`     | 같은 이름                  | write(사본으로 저장) / **destructive(원본 교체)** | 기본은 `이름 (수정됨).ext`로 저장. 원본 교체는 승인 + 재인증, 원본은 휴지통으로                 |
| `pdf_secure`                                                                                                    | 같은 이름                  | write                                             | 비밀번호는 에이전트 입력으로 받지 않고 **승인 카드에서 사용자가 입력**. 로그/결과에 남기지 않음 |
| `office_convert` (자체)                                                                                         | LibreOffice `--convert-to` | write                                             | docx/pptx/xlsx → pdf, 레거시 `.doc/.ppt/.xls` → OOXML                                           |

- 각 도구의 입력 zod 스키마는 Hermes 스크립트의 CLI/JSON 스펙과 `references/*.md`를 기준으로 만든다(구현 시 스크립트별 확인 `[확인 필요]`).
- `docx_validate`, `docx_common`, `_raster`, `pdf_form_layout`은 다른 스크립트가 내부에서 쓰고 도구로 내놓지 않는다.
- ADR 029의 `create_document`(마크다운 → md/docx/pdf)는 유지하되, docx/pdf는 gateway가 mdast를 `docx_create`/`pdf_create`의 JSON 스펙으로 바꿔 docrunner로 만든다.
  **`packages/docgen`과 `docx`/`pdfmake` 의존성은 두지 않는다.** notes 앱 "내보내기(DOCX/PDF)"도 같은 경로를 쓴다.

### 4. 벤더링과 수정

- Hermes 스크립트/`references`/`LICENSE`를 `services/docrunner/vendor/hermes/{microsoft-office,pdf}/`에 **특정 커밋으로 고정해 복사**한다.
  `UPSTREAM.md`에 원본 저장소, 커밋 해시, 가져온 날짜, 로컬 수정 목록을 적는다. 갱신은 스크립트로 다시 복사하고 차이를 PR에서 검토한다.
- 로컬 수정은 최소로 한다: ① `pdf_create`(및 reportlab을 쓰는 스크립트)에 Pretendard TTF 등록과 기본 글꼴 지정 ② Hermes 환경 부트스트랩 제거
  ③ (필요 시) 출력 경로를 scratch로 강제. 수정은 파일 상단 주석과 `UPSTREAM.md`에 남긴다.
- CI: docrunner 이미지에서 Hermes 테스트(`tests/test_docx_skill.py`, `test_powerpoint_skill.py`, `test_xlsx_skill.py`, `test_pdf_skill.py`)를 돌리고,
  자체 테스트(한글 PDF 생성 후 `pdf_read`로 되읽기, 경로 탈출 거부, 허용 목록 밖 도구 거부, LibreOffice 매크로 미실행)를 더한다.

### 5. 스킬 문서

- 번들 스킬 `microsoft-office`, `pdf`를 `modules/agent/skills/`에 둔다(ADR 030). 원문의 절차/주의사항/`references`는 유지하고,
  "terminal로 `python scripts/...` 실행" 부분은 위 도구 이름과 입력 형식으로 바꾼다. 원문 `license`/`author` 유지, `metadata.source`와 `modified: "true"`.
- OCR 관련 절(`ocr-extraction.md`)은 빼고, 스캔 PDF는 "텍스트가 없으면 사용자에게 알린다"로 바꾼다.

## 결과

- 장점: Hermes가 실제로 쓰고 테스트하는 문서 스크립트를 그대로 쓴다(Word 변경 추적/메모, 템플릿, 엑셀 재계산, PDF 양식 등 ADR 029의 TS 구현보다 범위가 넓다).
  에이전트는 재인증 없이 문서를 읽고, 쓰기는 등급대로 승인받는다. 컨테이너가 네트워크와 쓰기 권한이 없어 악성 문서의 피해 범위가 작다.
- 단점: Python + LibreOffice 이미지(수백 MB)와 컨테이너 하나가 는다. 상류 스크립트를 따라가는 유지 비용이 있다. OCR은 없다.
- ADR 029의 "3. 문서 생성 `packages/docgen`"과 `docx`/`pdfmake` 의존성은 이 ADR로 대체한다. TASK R18은 Python 라이브러리 + 한글 글꼴 확인으로 바뀐다.
- 다시 검토할 조건: OCR이 필요해지면 AGPL/GPL이 아닌 대안(Tesseract + `ocrmypdf`(MPL-2.0) 등)을 ADR로 검토한다.
  Hermes 스크립트 구조가 크게 바뀌면 고정 커밋을 유지하거나 자체 포크로 전환한다.
