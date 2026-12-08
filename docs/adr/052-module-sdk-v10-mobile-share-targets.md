# 052. 모듈 SDK v10: 모바일 셸(`app.mobile`, 셸 API)과 공유 타깃(`shareTargets`)

- 상태: 채택
- 날짜: 2026-12-07
- 관련: SPEC 5.2, 7.15.1, 7.15.2, TASK T13.1~T13.6, T13.10, ADR 006, ADR 049, ADR 053

## 배경

13단계에서 모듈이 선언해야 하는 것이 두 가지 늘었다.

1. **모바일 지원 여부** (SPEC 7.15.1): 모바일 셸이 앱을 전체 화면으로 띄울 때 좁은 화면용 레이아웃이 있는지 알아야 "데스크톱에서 열기 권장" 안내를 붙일 수 있다. 앱은 셸 종류, 뒤로 가기, 당겨서 새로고침을 셸과 맞춰야 한다.
2. **공유 타깃 저장 위치** (SPEC 7.15.2): `/share` 화면이 저장 위치 목록(받는 형식, 크기 제한)과 저장 핸들러를 매니페스트에서 만든다.

SPEC 5.2 초안은 `shareTargets`를 매니페스트에 두었지만 ADR 049와 같은 이유로 매니페스트(서버/웹 공통, 직렬화 가능)에는 선언만 두고 서버 코드(저장)와 웹 코드(옵션 편집기)는 각자의 모듈 정의에 둔다.

## 결정

`MODULE_SDK_API_VERSION`을 10으로 올린다.

### 모바일

- 매니페스트 `app.mobile?: "full" | "basic"` (기본 `basic`). `full`은 좁은 레이아웃을 제공한다는 약속이다. `basic`이면 모바일 셸이 상단에 "데스크톱에서 여는 것을 권장" 안내를 붙이고 그대로 띄운다.
- `HostApi.shell`: `kind()`, `subscribe()`, `mode()`, `setMode()`. 셸 선택(`auto`/`desktop`/`mobile`)은 기기별(`shell` device 설정 `shellMode`)이다.
- `HostApi.back.push(onBack) → release`: 앱 안 화면 단계(목록 → 상세)를 브라우저 히스토리와 맞춘다. 모바일 셸에서만 히스토리 항목을 쌓고 데스크톱에서는 아무것도 하지 않는다. 훅 `useBackStep(active, onBack)`.
- `HostApi.refresh.register(windowId, fn)`: 당겨서 새로고침. 등록하지 않은 앱은 셸이 다시 마운트한다. 훅 `useRefreshHandler(windowId, fn)`.
- `useNarrow(threshold = 640)`: 앱 바깥 요소의 실제 폭으로 좁은 레이아웃을 고른다. 모바일 셸뿐 아니라 데스크톱 창을 좁게 줄여도 같은 레이아웃이 된다(같은 컴포넌트, 같은 스토어).

### 공유 타깃

- 매니페스트 `shareTargets?: ShareTargetDef[]` (직렬화, `GET /api/modules`에 포함)
  - `{ id: "<moduleId>.<name>", name, description?, accepts: { text?, url?, files?: { accept: MIME[], maxBytes, maxCount } } }`
  - 받는 형식이 하나는 있어야 한다. `files.maxBytes` ≤ 200MB, `maxCount` ≤ 20, `accept`는 `type/sub`, `type/*`, `*/*`.
- 서버 모듈 `shareHandlers?: (ctx) => ShareHandlerDef[]`
  - `{ id, options: zod 객체, save(input, options, { signal, via: "share" | "capture" }) → { summary, link? } }`
  - 자기 매니페스트 `shareTargets`의 ID만 등록할 수 있다(시작할 때 거부). 같은 ID 핸들러가 두 개면 거부.
  - 실행 루프가 코어에 있는 모듈(agent)은 코어가 핸들러를 등록한다(`registry.addCoreShareHandler`, kdeconnect 트리거와 같은 방식).
  - gateway가 형식/크기/개수를 먼저 거르고 옵션을 zod로 검증한 뒤 부른다(ADR 053).
- 웹 모듈 `shareOptions?: Record<targetId, lazy ComponentType<ShareOptionsProps>>` — `/share` 화면의 저장 옵션 편집기. 매니페스트에 없는 ID는 `defineWebModule`이 거부한다.

### 이번 단계의 선언

| 모듈     | app.mobile | 공유 타깃    | 받는 형식                          | 옵션                           |
| -------- | ---------- | ------------ | ---------------------------------- | ------------------------------ |
| mail     | full       | -            | -                                  | -                              |
| notes    | full       | `notes.note` | 텍스트, 링크, 이미지 20MB × 10     | 새 메모(폴더) / 덧붙이기(메모) |
| files    | full       | `files.save` | 텍스트, 링크, 모든 파일 100MB × 10 | 폴더                           |
| tasks    | full       | `tasks.task` | 텍스트, 링크                       | 프로젝트                       |
| agent    | full       | `agent.chat` | 텍스트, 링크, 파일 20MB × 5        | 요청 문구                      |
| calendar | full       | -            | -                                  | -                              |
| settings | full       | -            | -                                  | -                              |
| 나머지   | basic      | -            | -                                  | -                              |

## 결과

- 장점: 저장 위치를 모듈이 늘릴 수 있고, 저장 경로 검증/이름 충돌은 각 모듈이 이미 쓰는 함수(`resolveSafePath`, `Vault`)로 한다. 앱은 셸을 몰라도 `useNarrow`/`useBackStep`만으로 모바일 셸에 맞는다.
- 단점: `basic` 앱(터미널, 모니터 등)은 좁은 화면에서 쓰기 불편하다(안내만).
- 테스트: `packages/module-sdk/src/v10.test.ts`.
