# 037. docrunner 구현: Hermes 커밋 고정, 도구 인자 계약, LibreOffice 매크로 차단, 한글 글꼴 확인

- 상태: 채택
- 날짜: 2026-12-03
- 관련: ADR 033, TASK R18, R20, T6.56~T6.61

## 배경

ADR 033은 Hermes `microsoft-office`/`pdf` 스크립트를 격리 컨테이너(docrunner)에서 허용 목록 도구로 돌리기로 했고, 구현 때 확인할 것을 남겼다:
상류 커밋과 파일 목록(R20), 스크립트별 CLI/JSON 스펙과 그에 맞는 인자 계약(zod 스키마의 근거), LibreOffice 매크로 차단 방법, reportlab·LibreOffice 한글 렌더링(R18).
이 ADR은 T6.56~T6.58의 구현 결과와 그 결정을 기록한다. compose(T6.59), gateway 도구(T6.60), 번들 스킬(T6.61)은 이 계약을 따른다.

## 조사 결과

- 상류: `https://github.com/NousResearch/hermes-agent` main, 커밋 **`2ce45c365562b052c065ee7dbe6a55faae8f4ff1`** (2026-12-03T01:01:41-08:00).
  경로는 ADR 033대로 `skills/productivity/microsoft-office`, `skills/productivity/pdf`. 둘 다 MIT(`Copyright (c) 2026 Nous Research`).
- ADR 033 표의 도구 30개가 모두 상류에 있다(빠진 도구 없음). `office_convert`만 자체 구현이다.
  `docx_validate`, `docx_common`, `_raster`, `pdf_form_layout`은 도구로 내놓지 않는다.
- `pdf_meta.py`는 읽기 전용이 아니다: 첨부 목록/추출(read)과 메타데이터 설정/삭제·첨부 추가(write)가 한 스크립트에 있다. 문서 메타데이터 읽기는 `pdf_read --meta`가 한다.
  → `pdf_meta`는 `mode`에 따라 위험도가 다르다(`list_attachments`/`extract_attachments`는 read, `set`/`clear`/`attach`는 write).
- reportlab을 쓰는 스크립트는 `pdf_create`, `pdf_make_form`, `pdf_stamp` 세 개다. Hermes 환경 부트스트랩(`hermes pm environment`/venv)은 SKILL.md에만 있고 스크립트는 의존하지 않는다(오류 메시지에 `$PY`가 나올 뿐).
- 스크립트는 `"default: in place"`(입력 덮어쓰기)가 많다. 실행기는 항상 출력 경로를 따로 넘기고 입력은 사본이라 원본에 닿지 않는다.
- LibreOffice `--convert-to`는 문서를 `MacroExecutionMode` 없이(기본 `NEVER_EXECUTE`) 연다(`desktop/source/app/dispatchwatcher.cxx`, 7.4). 매크로 설정과 무관하게 문서 매크로가 돌지 않는다.
  일반 열기는 `USE_CONFIG`라 설정을 따른다. 테스트 픽스처(문서 `dom:load` 이벤트에 Basic 매크로)로 실제 확인했다(아래 테스트).
- Debian bookworm의 `libreoffice-*-nogui` 7.4.7에는 Basic이 `libmergedlo.so`에 들어 있어 매크로 실행 자체는 가능하다(대조 실험에서 실행됨). 그래서 설정으로 막는 것이 의미가 있다.

## 결정

### 1. 벤더링 (T6.56, R20)

- `services/docrunner/vendor/hermes/{microsoft-office,pdf}/`에 `LICENSE`, `SKILL.md`, `scripts/`, `references/`, `tests/`를 위 커밋 그대로(LF) 복사했다. 파일 목록은 `vendor/hermes/UPSTREAM.md`.
- 제외: `pdf/scripts/extract_pymupdf.py`(AGPL-3.0), `pdf/scripts/extract_marker.py`(GPL-3.0), `pdf/references/ocr-extraction.md`.
- 로컬 수정은 `vendor/local-modifications.patch` 하나로 관리하고, `scripts/update-vendor.sh <sha>`가 상류를 다시 받아 OCR 파일을 지우고 패치를 재적용한다(적용 실패 시 중단).
  같은 커밋으로 돌리면 현재 vendor와 바이트 단위로 같다(검증함). 수정 목록:
  1. `pdf/scripts/_fonts.py`(신규): Pretendard Regular/Bold TTF 등록, `<b>`/`<i>` 매핑, `rl_config.canvas_basefontname`. 글꼴 파일이 없으면 Helvetica로 폴백.
  2. `pdf_create.py`: 모든 문단 스타일, 표 셀(머리글 Bold), 쪽 번호에 Pretendard.
  3. `pdf_make_form.py`: 라벨/라디오 캡션에 Pretendard. AcroForm 필드 값은 reportlab 제약(표준 14 글꼴)으로 Helvetica 그대로 → **한글 필드 값은 외관에 보이지 않는다**.
  4. `pdf_stamp.py`: 기본 `--font`를 Pretendard로.
  5. `pdf_read.py`: `--meta`의 스캔 페이지 안내가 제외된 OCR 문서를 가리키지 않게.
- 출력 경로를 스크립트 안에서 scratch로 강제하는 수정(ADR 033 ③)은 하지 않았다. 실행기가 경로를 정하므로 필요 없다.

### 2. 이미지 (T6.57)

- 베이스 `python:3.12.16-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64`.
- apt(`--no-install-recommends`): `libreoffice-writer-nogui`, `libreoffice-calc-nogui`, `libreoffice-impress-nogui`(7.4.7), `fonts-noto-cjk`, `poppler-utils`(`pptx_render`의 `pdftoppm`).
- Pretendard v1.3.9 릴리스 zip(sha256 `04be351a74d6bf7d60c480a3087e51d185485d35a52023142af1df19eb8c428a`, `ADD --checksum` + `sha256sum -c`)에서
  `public/static/alternative/*.ttf` 9개를 `/usr/share/fonts/truetype/pretendard/`에 넣는다(reportlab은 CFF OTF를 못 쓰므로 TTF).
- `requirements.txt`: Hermes 고정 버전(python-docx 1.2.0, python-pptx 1.0.2, openpyxl 3.1.5, reportlab 5.1.0, pypdf 6.21.4, pdfplumber 0.11.10, pypdfium2 5.14.0)과
  간접 의존성(lxml 6.2.1, pillow 13.0.0, pdfminer-six 20260107, cryptography 51.0.0 등)을 `pip-compile --generate-hashes`로 고정, `pip install --require-hashes --only-binary=:all: --no-deps`.
  테스트 전용 `requirements-dev.txt`(pytest 9.2.0, 해시). 재생성은 `scripts/compile-requirements.sh`(같은 베이스 이미지에서 pip-tools 7.7.0).
- 사용자 uid/gid **10001**(호스트 로그인 사용자 1000과 겹치지 않게). `HOME=/tmp`, `TMPDIR=/tmp`, 읽기 전용 루트 + `/tmp` tmpfs(noexec 가능)에서 동작한다. 런타임 네트워크 불필요.
- `/scratch`는 10001 소유, 모드 2770. 작업 디렉터리 2770, 출력 파일 0660 → gateway는 `group_add: ["10001"]`로 읽고 지운다.
- 타깃: `runtime`(기본), `test`(= runtime + pytest + tests).

### 3. 실행기 API (T6.58)

- 표준 라이브러리 `ThreadingHTTPServer`. `GET /health`(인증 없음), `POST /run`(Bearer). 동시 실행 2(`DOCRUNNER_MAX_CONCURRENCY`), 넘치면 503 `BUSY`.
- 토큰: `DOCRUNNER_TOKEN_FILE`(권장) 또는 `DOCRUNNER_TOKEN`, 32자 미만/없음이면 기동 거부. 비교는 양쪽 SHA-256 후 `hmac.compare_digest`. 자식 프로세스 환경에는 넣지 않는다.
  gateway가 첫 기동 때 토큰 파일을 만들므로 파일이 생길 때까지 최대 `DOCRUNNER_TOKEN_WAIT_SECONDS`(기본 120초) 기다린다. 파일은 uid 10001이 읽을 수 있어야 한다(gid 10001, 0640).
- 요청 `{"tool", "args", "jobId"}`(ADR 033의 별도 `inputs[]`는 두지 않고 입력 경로를 `args`의 필드로 받는다). 모르는 키는 거부.
- 인자: 도구별 선언형 스키마(`runner/tools.py`, `runner/specs.py`)로 검증 → 모르는 키·`null` 거부, 문자열 길이/배열 크기/숫자 범위 제한, 도구별 교차 규칙. `tools.json`은 같은 정의에서 생성(`python -m runner.dump_tools`)하고 테스트가 일치를 확인한다.
- argv: 문자열 옵션은 `--opt=value`로 넘겨 `-`로 시작하는 값이 플래그로 해석되지 않게 한다. `nargs` 옵션(`pptx_edit`)은 공백 없는 `-…` 값을 거부한다.
  `python -E -s -B <script>`로 실행, `shell=False`, `start_new_session=True`, 최소 환경(PATH/HOME/TMPDIR/LANG/글꼴 경로), `prlimit --fsize --core=0`.
- 입력: `FILES_ROOT` 상대 경로만(빈/`.`/`..` 세그먼트, 절대 경로, 백슬래시, NUL, 제어 문자 거부). 디렉터리 fd를 따라가며 요소마다 `lstat`(심볼릭 링크 거부) + `O_NOFOLLOW`로 열고,
  최종 `realpath`가 루트 안인지 확인한 뒤 호출별 임시 디렉터리 `in/<n>/<basename>`으로 복사(최대 100MiB)해서 그 사본을 넘긴다. 스펙 안의 이미지 `path`도 같다.
  reportlab 문단 마크업의 `<img>`는 거부한다(임의 경로 읽기 방지).
- 출력: 호출별 임시 디렉터리 `out/`에 만들고, 도구가 선언한 파일(또는 출력 디렉터리 안의 허용 확장자 정규 파일)만 `SCRATCH_ROOT/<jobId>/`로 복사 후 원자적 교체.
  이름은 basename(1~128자, `.`/`-`로 시작 금지, `/ \ < > : " | ? *`·제어 문자 금지, 도구별 확장자). 최대 300개/200MiB. 같은 이름은 덮어쓴다.
  출력 디렉터리를 쓰는 도구(`outputDir`/`csvDir`)의 `outputs[].name`은 `<dir>/<file>` 형태로 `/`가 정확히 하나 들어간다.
- 시간 제한 60초, LibreOffice 도구 120초. 초과·종료 후 프로세스 그룹 전체 `SIGKILL`(soffice 자식까지). stdout/stderr 각 256KiB, 임시/루트/벤더 절대 경로를 지운다.
- 응답(실행됨): HTTP 200 `{"ok", "tool", "exitCode", "durationMs", "stdout", "stdoutTruncated", "stderr", "stderrTruncated", "outputs":[{"name","size"}], "json"?, "skippedOutputs"?, "error"?}`.
  요청 오류: 4xx/5xx `{"ok":false,"error":{"code","message"}}`. 코드: `UNAUTHORIZED`, `NOT_FOUND`, `METHOD_NOT_ALLOWED`, `PAYLOAD_TOO_LARGE`(4MiB), `BAD_JSON`, `INVALID_REQUEST`, `UNKNOWN_TOOL`, `INVALID_ARGS`, `PATH_REJECTED`, `INPUT_NOT_FOUND`, `INPUT_TOO_LARGE`, `BUSY`, `INTERNAL`;
  실행 결과 오류(200, `ok:false`): `TOOL_FAILED`, `TIMEOUT`, `OUTPUT_MISSING`, `OUTPUT_LIMIT`.

### 4. LibreOffice 매크로 차단

- 모든 LibreOffice 실행(`office_convert`, 상류 `pptx_render.py`/`xlsx_recalc.py`가 부르는 `soffice`)은 PATH 맨 앞의 래퍼 `/opt/docrunner/bin/soffice`를 거친다. 상류 스크립트는 수정하지 않았다.
- 래퍼는 호출마다 `$TMPDIR/lo-*` 프로필을 만들고 실행 **전에** `user/registrymodifications.xcu`를 쓴 뒤
  `soffice -env:UserInstallation=file://… --headless --norestore --nologo --nodefault --nolockcheck`로 실행하고, 끝나면 프로필을 지운다.
- 설정 키:
  - `/org.openoffice.Office.Common/Security/Scripting` `MacroSecurityLevel` = `3`(매우 높음, 신뢰 위치 없음)
  - `/org.openoffice.Office.Common/Security/Scripting` `DisableMacrosExecution` = `true`
  - `/org.openoffice.Office.Common/Security/Scripting` `BlockUntrustedRefererLinks` = `true`, `SecureURL` = 빈 목록
  - `/org.openoffice.Office.Calc/Content/Update` `Link` = `1`(갱신 안 함), `/org.openoffice.Office.Writer/Content/Update` `Link` = `2`(갱신 안 함): 외부/로컬 파일 링크를 열 때 끌어오지 않는다.
- 두 겹이다: `--convert-to` 자체가 `NEVER_EXECUTE`이고, 일반 열기에서도 위 설정이 막는다.

### 5. 도구 인자 계약 (요약, 정본은 `tools.json`)

공통: `input`/`inputs[]`/`stamp`/`image`/`attachment`/스펙 이미지 `path`는 입력 경로, `output`은 출력 이름, `outputDir`/`csvDir`은 출력 하위 디렉터리 이름.

| 도구                                                                           | 필수                                                                   | 선택                                                                                                                                                           | 출력                          |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `docx_read`                                                                    | input(.docx)                                                           | mode(text\|structure\|styles\|revisions\|images), outputDir                                                                                                    | images: `<outputDir>/*`       |
| `pptx_read`                                                                    | input(.pptx)                                                           | mode(outline\|notes\|images), outputDir                                                                                                                        | images: `<outputDir>/*`       |
| `xlsx_read`                                                                    | input(.xlsx)                                                           | mode(sheets\|json\|csv\|formulas\|notes\|names), sheet, dataOnly                                                                                               | 없음(stdout)                  |
| `pdf_read`                                                                     | input(.pdf)                                                            | mode(text\|tables\|meta\|fields), csvDir, password                                                                                                             | tables+csvDir: CSV            |
| `pdf_meta`                                                                     | input, mode(list_attachments\|extract_attachments\|set\|clear\|attach) | output, outputDir, attachment, title, author, subject, keywords, password                                                                                      | output 또는 `<outputDir>/*`   |
| `xlsx_to_csv`                                                                  | input(.xlsx), output(.csv)                                             | sheet, encoding, delimiter, dataOnly                                                                                                                           | output                        |
| `pdf_page_image`                                                               | input(.pdf)                                                            | pages, dpi(36–300), outputDir, prefix, password                                                                                                                | `<outputDir>/<prefix>NNN.png` |
| `docx_create` / `pptx_create` / `xlsx_create` / `pdf_create` / `pdf_make_form` | output, spec                                                           | –                                                                                                                                                              | output                        |
| `docx_template`                                                                | input, output, values{token:string}                                    | strict                                                                                                                                                         | output                        |
| `pptx_from_template`                                                           | input, output                                                          | values, addSlides                                                                                                                                              | output                        |
| `csv_to_xlsx`                                                                  | input(.csv), output(.xlsx)                                             | sheetName, encoding, delimiter, noInfer, plain                                                                                                                 | output                        |
| `pdf_merge`                                                                    | inputs(2–50), output                                                   | bookmarks                                                                                                                                                      | output                        |
| `pdf_split`                                                                    | input, output, pages                                                   | rotate, compress, password                                                                                                                                     | output                        |
| `pdf_watermark`                                                                | input, stamp, output                                                   | under, password                                                                                                                                                | output                        |
| `pdf_stamp`                                                                    | input, output, x, y, text\|image                                       | pages, font, fontSize, color, rotation, opacity, width, height, under, password                                                                                | output                        |
| `pdf_fill_form`                                                                | input, output, fields{name:string\|boolean}                            | flatten, password                                                                                                                                              | output                        |
| `pptx_render`                                                                  | input(.pptx)                                                           | outputDir, prefix, dpi(36–200)                                                                                                                                 | `<outputDir>/<prefix>-N.png`  |
| `docx_edit`                                                                    | input, output, op                                                      | find, replace, bodyOnly, table, row, col, text, index, style (op별)                                                                                            | output                        |
| `docx_comments`                                                                | input, op(list\|add\|delete)                                           | output, target, text, author, initials, id                                                                                                                     | add/delete: output            |
| `docx_revisions`                                                               | input, op(list\|accept_all\|reject_all\|accept\|reject)                | output, id                                                                                                                                                     | list 외: output               |
| `pptx_edit`                                                                    | input, output, 편집 1개 이상                                           | replaceText, chartData, swapImage, removeSlide, moveSlide, duplicateSlide, setBackground, hyperlink, enableSlideNumber, setFooter, setNotes, appendNotes       | output                        |
| `xlsx_edit`                                                                    | input, output, 편집 1개 이상                                           | sheet, renameSheet, copySheet, insert/deleteRows/Cols, set, append, addTable, tableAppend, defineName, deleteName, hyperlink, note, clearNote, protect, recalc | output                        |
| `xlsx_restructure`                                                             | input, output, op, index                                               | sheet, count                                                                                                                                                   | output                        |
| `xlsx_recalc`                                                                  | input, output                                                          | –                                                                                                                                                              | output                        |
| `pdf_secure`                                                                   | input, output, mode(encrypt\|decrypt)                                  | userPassword, ownerPassword, password                                                                                                                          | output                        |
| `office_convert`                                                               | input, output, format(pdf\|docx\|xlsx\|pptx)                           | –                                                                                                                                                              | output                        |

- `xlsx_edit`의 `--list-tables`는 내놓지 않았다(`xlsx_read --sheets`가 표 목록을 준다).
- 비밀번호(`pdf_*` password, `pdf_secure`)는 스크립트 argv로 넘어간다. 컨테이너 안 같은 uid 프로세스만 볼 수 있고 응답·로그에는 남지 않는다(로그는 tool/jobId/ok/exit만).

### 6. 한글 글꼴 확인 (R18)

- reportlab: `pdf_create` 결과 PDF의 글꼴은 `Pretendard-Regular`/`Pretendard-Bold` 서브셋만(Helvetica 참조 없음), `pdf_read`(pdfplumber)로 본문·제목·굵은 글씨·표 셀 한글이 그대로 추출된다. `pdf_stamp` 한글도 추출된다.
- LibreOffice: python-docx/pptx/openpyxl로 만든 한글 문서를 `office_convert`로 PDF 변환하면 한글은 `Noto Sans/Serif CJK`로 대체 렌더링되고 텍스트가 그대로 추출된다(docx, pptx, xlsx 확인).
  생성 문서에 `lang=ko`가 없어 내장 글꼴 이름은 CJK JP 면으로 나온다(한글 글리프는 같고, 한자 자형만 일본식일 수 있다). 필요해지면 fontconfig로 KR 면을 우선하는 설정을 별도로 검토한다.
- 한계: `pdf_make_form`/`pdf_fill_form`의 AcroForm 필드 값 한글은 외관이 생성되지 않는다(뷰어가 NeedAppearances로 다시 그리면 보일 수 있음).

### 7. 테스트

- 이미지 안에서 `--read-only --tmpfs /tmp:noexec --cap-drop ALL --security-opt no-new-privileges --network none --memory 2g --pids-limit 256`로 **194개 통과**.
  - Hermes 90개: `test_docx_skill.py` 30, `test_powerpoint_skill.py` 23(LibreOffice 렌더 포함), `test_xlsx_skill.py` 14(재계산 포함), `test_pdf_skill.py` 23. 건너뜀 없음.
  - 자체 104개: 경로 탈출(`..`, 절대, 백슬래시, 심볼릭 링크 파일/디렉터리/스펙 이미지), 출력 이름/jobId 검증, 허용 목록 밖 도구 거부, 인증과 `compare_digest` 사용, 토큰 없는 기동 거부,
    한글 PDF 왕복, LibreOffice 한글 변환, 매크로(대조: 허용 프로필+일반 열기에서 실행됨 / 잠금 프로필 일반 열기·`office_convert` pdf·docx에서 미실행 / `--convert-to`는 허용 프로필에서도 미실행),
    시간 초과 시 손자 프로세스까지 종료, 출력 크기 제한, 오류 출력 경로 제거, 30개 도구 전부 실제 실행, `tools.json` 최신 여부.
- 이미지 크기: 루트 파일시스템 약 725MB(LibreOffice 234MB, 글꼴 116MB, Python 패키지 102MB), `docker image ls` 표시 1.1GB.

## 결과

- gateway는 `tools.json`(JSON Schema 형태 + `rules`)과 위 표로 zod 스키마를 만들고, 응답의 `outputs[].name`을 `docrunner-scratch/<jobId>/` 기준으로 읽어 files에 반영한다.
- 상류 갱신은 스크립트 한 번 + 패치 재적용으로 끝나고, 패치가 깨지면 바로 드러난다. 새 스크립트 CLI가 바뀌면 `runner/tools.py`와 `tools.json`을 같이 고친다.
- 남은 위험: 토큰 파일과 `/data/files` 전체는 컨테이너 uid가 읽을 수 있다(설계상 읽기 전용 접근). 문서 링크 갱신은 껐고 네트워크가 없어 외부 유출 경로는 없다.
- 다시 검토할 조건: Hermes가 의존성 버전을 올리면(테스트 통과 확인 후) `requirements.in`을 따라 올린다. 한자 자형 문제가 보고되면 fontconfig KR 우선 설정을 추가한다.
