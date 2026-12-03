# 029. 에이전트 쓰기 도구(메일/문서/일정), 문서 생성(DOCX/PDF), 모듈 SDK v6

- 상태: 제안
- 날짜: 2026-12-03
- 관련: SPEC 5.2, 7.10, 7.10.1, 7.10.4, TASK R18, T6.29~T6.35, ADR 006, 025, 030, 031, 033(문서 생성 부분 대체)

## 배경

사용자가 에이전트에 메일 쓰기와 문서 작성 기능을 요청했다 (2026-12-03, `docs/decisions.md`). 문서 형식은 **마크다운 노트, DOCX, PDF** 모두.
SPEC 7.10은 도구 예시(`search`, `read_mail`, `list_events`, `create_note`, `send_phone_file`)와 위험도 등급만 정하고,
쓰기 도구의 입력/미리보기/승인 방식과 문서 생성 방법은 정하지 않았다.

현재 상태: `AgentToolDef`(`name`, `description`, `risk`, `input`, `execute`)만 있고 승인 카드에 보여 줄 미리보기와 결과의 신뢰 여부를 표시할 방법이 없다.
도구는 mail `read_mail`(스니펫만), contacts 조회 둘뿐이다.

## 조사 결과 (R18, 2026-12-03)

- **docx** 9.16.2 (2026-11-28, MIT, dolanmiu/docx): 순수 JS로 DOCX를 만든다. 제목/문단/굵게·기울임/목록/표/이미지/하이퍼링크 지원. Node에서 `Packer.toBuffer`.
- **pdfmake** 0.3.15 (2026-11-20, MIT): 선언형 문서 정의 → PDF. pdfkit 기반이고 TTF 글꼴을 등록해 서브셋으로 넣는다. 표/목록/이미지/머리글·바닥글 지원.
- 대안 **pdf-lib** 1.17.1은 2021년 이후 릴리스가 없고 레이아웃 엔진이 없다. 헤드리스 Chromium(HTML → PDF)은 이미지가 수백 MB 커져서 쓰지 않는다.
- **한국어 글꼴**: 이미 쓰는 `pretendard` 1.3.9(OFL-1.1) 패키지에 정적 TTF가 있다 (`dist/public/static/alternative/Pretendard-Regular.ttf`, `-Bold.ttf` 등, 각 약 2.7MB).
  기울임 글꼴은 없다. pdfmake의 서브셋 임베딩으로 실제 한글이 깨지지 않는지는 구현 시 테스트로 확인한다 `[확인 필요]`.
- 마크다운 파싱은 이미 있는 `@desk/markdown`(unified/remark, GFM, 프론트매터)의 mdast를 그대로 쓴다.

## 결정

### 1. 모듈 SDK v6 (매니페스트 변경, ADR 006 규칙)

- `AgentToolDef`에 선택 필드를 더한다.
  - `preview?: (input, ctx) => Promise<ToolPreview>`: `write` 이상 도구의 승인 카드 내용. `ToolPreview`는 `{ title, summary, diff? , fields?: {label, value}[] , links?: {label, uri}[] }`처럼 직렬화 가능한 값만.
    `write` 이상인데 `preview`가 없으면 gateway가 입력 JSON을 그대로 보여 준다.
  - `untrusted?: boolean`: 결과에 외부 콘텐츠(메일 본문, 파일 내용, 웹)가 들어 있다. gateway가 결과를 `<untrusted_content>`로 감싸고,
    이 run을 "외부 콘텐츠를 읽음" 상태로 표시한다 (SPEC 7.10: 이후 `external` 호출은 항상 승인).
- `ServerModule.agentSkills?: { dir: string }`: 모듈이 함께 배포하는 스킬 디렉터리 (ADR 030).
- 기존 모듈은 수정 없이 동작한다 (모두 선택 필드).

### 2. 도구 카탈로그 (6단계)

| 모듈     | 도구                           | 위험도      | 비고                                                                                                                   |
| -------- | ------------------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------- |
| search   | `search`                       | read        | 청크 + 출처 딥링크, untrusted                                                                                          |
| mail     | `read_mail`                    | read        | 목록/스니펫 (기존)                                                                                                     |
| mail     | `get_mail`                     | read        | 본문은 정화된 텍스트, untrusted                                                                                        |
| mail     | `draft_mail`                   | write       | 새 메일/답장/전달 초안 생성·수정. 첨부는 files 경로(검증)로만. 미리보기: From/To/제목/본문/첨부                        |
| mail     | `send_mail`                    | external    | **입력은 `draftId`만.** 승인 + 패스키 재인증. 승인 시점 초안의 내용 해시를 고정하고 발송 직전에 다시 비교(바뀌면 거부) |
| notes    | `read_note`                    | read        | untrusted                                                                                                              |
| notes    | `create_note`                  | write       | 경로 검증, 이미 있으면 실패                                                                                            |
| notes    | `update_note`                  | write       | 전체 또는 부분 교체, diff 미리보기, etag 충돌 시 실패                                                                  |
| files    | `list_files`, `read_file`      | read        | 텍스트만, 크기 제한(예: 256KB), untrusted                                                                              |
| files    | `create_document`              | write       | 마크다운 원문 → md/docx/pdf. 기존 파일 덮어쓰기는 `destructive`                                                        |
| calendar | `list_events`                  | read        |                                                                                                                        |
| calendar | `create_event`, `update_event` | write       |                                                                                                                        |
| calendar | `delete_event`                 | destructive |                                                                                                                        |
| contacts | 조회 (기존)                    | read        |                                                                                                                        |

- 메일 발송은 **항상 초안을 거친다.** 에이전트가 본문을 바로 보내는 도구는 두지 않는다. 사용자는 승인 카드에서 실제로 나갈 초안을 보고, 메일 앱에서 고칠 수도 있다.
- 에이전트의 쓰기 도구는 보호 경로(`/.agent/` 아래 스킬, `.trash` 등)에 쓰지 못한다 (ADR 030, 지속형 인젝션 방지). files 경로 검증 함수(T2.1)에 "에이전트 쓰기 금지 접두사"를 더해 한 곳에서 막는다.

### 3. 문서 생성 → **ADR 033으로 대체**

처음에는 `packages/docgen`(TS, `docx` + `pdfmake`)을 계획했으나, Hermes `microsoft-office`/`pdf` 스크립트를 격리 컨테이너(docrunner)에서
타입 도구로 실행하는 방식으로 바꿨다 (ADR 033). 아래 원칙만 이 ADR에 남는다.

- `create_document`의 입력은 마크다운 문자열(+ 선택 메타: 제목, 작성자, 용지 A4/Letter). `@desk/markdown` mdast를 docrunner 스크립트의 JSON 스펙으로 바꾼다.
- **raw HTML은 해석하지 않는다.** 이미지는 files 볼륨 안의 경로만, **원격 이미지는 가져오지 않는다** (SSRF, 추적 방지). 크기/개수 제한.
- 실행은 작업 큐, 크기/시간 제한. 결과는 files 볼륨에 저장하고 이름 충돌 규칙(T2.8)을 따른다. notes 앱 "내보내기(DOCX/PDF)"도 같은 경로.

## 결과

- 사용자는 "이번 주 회의록 정리해서 PDF로 만들고 팀장님께 메일 초안 써 줘" 같은 요청을 할 수 있다: `search` → `create_document`(승인) → `draft_mail`(승인, 첨부) → 사용자가 직접 보내거나 `send_mail`(승인 + 재인증).
- 문서 도구(docx/pptx/xlsx/pdf 읽기·생성·수정)의 카탈로그와 위험도는 ADR 033에 있다. 위 표의 `create_document`는 그 위의 고수준 도구다.
- 조사 결과의 `docx`/`pdfmake`는 채택하지 않았다(ADR 033). 기록으로만 남긴다.
