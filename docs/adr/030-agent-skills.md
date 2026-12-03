# 030. 에이전트 스킬: agentskills.io 형식, 점진적 로드, Hermes Agent 스킬 이식

- 상태: 제안
- 날짜: 2026-12-03
- 관련: SPEC 7.10, 7.10.2, TASK R16, T6.36~T6.40, T7.14, ADR 029

## 배경

사용자가 에이전트에 "스킬" 기능을 요청했고, Hermes Agent의 스킬을 가져와도 좋다고 했다. 범위는 **지시문형 스킬 몇 개만 이식**으로 정했다 (2026-12-03, `docs/decisions.md`).
스킬은 특정 작업의 절차/규칙을 담은 문서로, 필요할 때만 컨텍스트에 불러온다. 도구(실행 능력)와 달리 권한을 늘리지 않는다.

## 조사 결과 (R16, 2026-12-03)

- **agentskills.io 사양** (https://agentskills.io/specification): 스킬 = 디렉터리 + `SKILL.md`(YAML 프론트매터 + 마크다운).
  - 필수: `name`(1~64자, 소문자/숫자/하이픈, 앞뒤·연속 하이픈 금지, **디렉터리 이름과 같아야 함**), `description`(1~1024자, 무엇을/언제).
  - 선택: `license`, `compatibility`(≤500자), `metadata`(문자열 맵), `allowed-tools`(실험적, 사전 승인 도구 목록).
  - 선택 디렉터리: `scripts/`(실행 코드), `references/`(필요 시 읽는 문서), `assets/`(템플릿 등).
  - 점진적 공개: ① 메타데이터(스킬당 ~100토큰)는 시작 시 전부, ② 본문(<5000토큰 권장)은 활성화할 때, ③ 리소스는 필요할 때.
- **Hermes Agent** (NousResearch/hermes-agent, MIT): agentskills.io 호환. `skills_list` → `skill_view(name)` → `skill_view(name, path)` 3단계 로드.
  프론트매터에 사양 밖 필드(`version`, `author`, `platforms`, `metadata.hermes.{tags,category,related_skills,...}`)를 쓴다 → `metadata`가 문자열 맵이 아닐 수 있다.
  번들 스킬 다수는 CLI(himalaya, gws)나 Python 스크립트에 의존한다. 각 스킬의 `license` 필드는 대부분 MIT.
- 이식 후보 확인 (2026-12-03, `skills/` main 브랜치 SKILL.md 원문):
  | 스킬                                                      | 스크립트 의존                           | 판단                                                              |
  | --------------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------- |
  | `email/email-inbox-triage` (MIT, Ben Barclay)             | 없음 (himalaya/google-workspace 언급만) | 이식, 연결 도구를 `read_mail`/`get_mail`/`draft_mail`로 바꿈      |
  | `creative/humanizer` (MIT, 원작 blader/humanizer)         | 없음                                    | 이식 (영어 기준 규칙이라 한국어 적용 주의 문구 추가)              |
  | `productivity/document-to-action-items` (MIT)             | 없음 (pdf/microsoft-office 언급만)      | 이식, `pdf_read`/`docx_read`/`read_file`로 바꿈                   |
  | `productivity/meeting-action-items` (MIT)                 | 없음                                    | 이식                                                              |
  | `productivity/weekly-review-planning` (MIT)               | 없음                                    | 이식, `list_events`/`search`/notes 도구로 바꿈                    |
  | `research/grounded-citations`                             | 있음 (ledger 스크립트)                  | 제외 (터미널 단계 이후 재검토)                                    |
  | `productivity/microsoft-office`, `productivity/pdf` (MIT) | Python 스크립트                         | **스크립트까지 이식** (docrunner 컨테이너, ADR 033). PDF OCR 제외 |
  | `himalaya`, `google-workspace`, `obsidian`                | CLI/Python                              | 제외 (같은 일을 내장 도구가 함)                                   |

## 결정

1. **형식**: agentskills.io 사양을 따른다. 프론트매터는 zod로 검증하되 사양 밖 필드는 버리지 않고 `extra`로 보관한다(Hermes 호환).
   `metadata`가 문자열 맵이 아니어도 거부하지 않는다. `name` 규칙 위반, 디렉터리 이름 불일치, `SKILL.md` 64KB 초과는 **로드 거부**하고 UI에 이유를 표시한다.
2. **소스와 우선순위** (같은 이름이면 앞이 이김, 가려진 것은 UI에 표시):
   1. 사용자: files 볼륨 `/.agent/skills/<name>/` (files 앱/SMB에서 보이고 notes로 편집 가능)
   2. 모듈: `ServerModule.agentSkills.dir` (모듈 SDK v6, ADR 029)
   3. 번들: `modules/agent/skills/` (Hermes 이식 + 자체 스킬)
3. **로드 방식** (점진적 공개):
   - 켜진 스킬의 `name` + `description`을 시스템 프롬프트에 목록으로 넣는다 (상한: 스킬 100개, 목록 12KB. 넘치면 경고).
   - 도구 `load_skill(name)` (read): 본문을 돌려준다. 도구 `read_skill_file(name, path)` (read): `references/`, `assets/`의 텍스트 파일.
     경로는 스킬 디렉터리 하위로 정규화·검증(files 경로 검증 재사용), 심볼릭 링크 거부, 파일당 256KB.
   - 대화 입력이 `/<skill-name>`으로 시작하면 해당 스킬을 미리 불러온다(최대 5개, 스포트라이트 `?`에서도 동작).
   - 스킬 목록은 run 시작 시 고정한다(프롬프트 캐시 유지). 바뀐 스킬은 다음 run부터.
4. **신뢰와 권한**:
   - 스킬 본문은 사용자가 설치한 지시문이므로 `<untrusted_content>`로 감싸지 않는다. 대신 **스킬은 도구 권한을 바꾸지 못한다**: `allowed-tools`는 읽기만 하고 무시한다(승인 우회 불가).
   - 에이전트 쓰기 도구는 `/.agent/` 아래에 쓰지 못한다 (ADR 029). 메일/웹에서 읽은 인젝션이 스킬을 심어 다음 run에 지속되는 것을 막는다.
     자동 스킬 생성(Hermes `skill_manage`)은 두지 않는다.
   - 가져오기(zip/폴더)는 UI에서만, zip slip 방지(T2.10 재사용), 크기/파일 수 제한, 가져오기 감사 로그.
5. **`scripts/`**: 스킬의 스크립트를 범용으로 실행하지 않는다. 예외는 번들 `microsoft-office`/`pdf`로, 스크립트를 docrunner 컨테이너에 벤더링해
   허용 목록의 타입 도구로만 부른다 (ADR 033). 그 밖의 스킬 스크립트는 7단계 이후 에이전트 터미널 도구(`destructive`, 승인 + 재인증)로만 실행할 수 있다 (T7.14).
   `compatibility`는 UI에 표시만 한다.
6. **켜기/끄기**: 스킬별 on/off는 agent 모듈 `system` 설정에 이름 목록으로 저장한다. 번들 스킬은 기본 on, 사용자 가져오기는 기본 off(검토 후 켬).
7. **번들 스킬**: 위 표의 지시문형 이식 5개 + 스크립트 포함 이식 2개(`microsoft-office`, `pdf`, ADR 033) + 자체 `mail-writing`(한국어 업무 메일 형식, 존칭, 제목 규칙, 초안까지만), `document-writing`(보고서 구조 → `create_document`).
   이식본은 원문 프론트매터의 `license`/`author`를 유지하고 `metadata`에 `source`(원본 경로 + 커밋), `modified: "true"`를 적는다.
   `modules/agent/skills/THIRD_PARTY.md`에 출처와 MIT 전문을 둔다.

## 결과

- 장점: 다른 에이전트(Hermes, Claude Code, OpenCode 등)와 같은 형식이라 사용자가 스킬을 그대로 옮겨 쓸 수 있다. 권한은 늘지 않는다.
- 단점: 자기 개선 루프(에이전트가 스킬 생성/수정)는 보안상 뺐다. 원하면 "초안 제안 → 사용자 승인 후 저장" 흐름을 별도 ADR로 검토한다.
- 다시 검토할 조건: 스킬 수가 많아져 목록이 컨텍스트를 압박하면 `search_skills` 도구로 바꾼다. agentskills.io 사양이 바뀌면 로더를 맞춘다.
