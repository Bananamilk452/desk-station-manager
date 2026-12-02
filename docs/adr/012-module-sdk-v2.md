# 012. 모듈 SDK v2: kv, 이벤트, 작업 큐, 경로, 재인증 헤더, 파일 열기 연결

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 5.2, 7.1, 7.2, TASK T2.6, T2.11, T2.12, T2.19, T2.21, T2.35, ADR 006

## 배경

2단계의 files/notes 모듈은 1단계 `ModuleContext`(notify, getSettings, getSecret, audit, logger)만으로는 만들 수 없다.

- 파일 볼륨과 캐시 디렉터리 위치를 알아야 한다.
- 즐겨찾기처럼 작은 상태를 저장해야 한다. 모듈은 DB에 직접 접근하지 않는다(ADR 006).
- 복사/업로드 진행률과 외부 수정 알림을 브라우저로 실시간 보내야 한다 (SSE).
- 변경 감지 결과를 인덱싱 작업 큐에 넣어야 한다 (pg-boss).
- SMB 자격증명 변경은 재인증(step-up)이 필요한데, 모듈 라우트는 세션 정보를 모른다.
- 파일 관리자가 `.md`를 notes로 열려면 어떤 앱이 어떤 확장자를 여는지 알아야 한다.

## 결정

`MODULE_SDK_API_VERSION`을 2로 올리고 다음을 추가한다. 기존 필드는 그대로다 (v1 모듈은 수정 없이 동작).

**매니페스트**

- `app.opens?: string[]`: 앱이 여는 파일 확장자(소문자, 점 없이). 셸의 `host.appForFile(path)`가 이 값으로 앱을 찾고, `{ path }` 파라미터로 연다.

**서버 `ModuleContext`**

- `paths: { data, cache }`: `DATA_DIR`(기본 `/data`)과 `CACHE_DIR`(기본 `/cache`, 새 환경변수). 파일 볼륨은 `<data>/files`.
- `kv: { get(key, schema), set, delete }`: Postgres `module_kv(module_id, key, value jsonb)`. 읽을 때 zod로 검증하고, 형식이 틀리면 null.
- `jobs: { register, enqueue }`: pg-boss. 큐 이름 앞에 `<moduleId>.`가 붙는다.
- `publish(type, data)`: 로그인된 모든 SSE 연결(`/api/notifications/stream`)에 `event: module`, `data: { moduleId, type, data }`로 보낸다.
- `isReauthed(request)`: gateway가 모듈 요청을 넘길 때 세션의 재인증이 유효하면 내부 헤더 `x-desk-reauth: 1`을 붙인다. **클라이언트가 보낸 `x-desk-*` 헤더는 gateway가 먼저 지운다** (기기 ID 헤더 `x-desk-device`만 예외).
- `ServerModule.stop?(ctx)`: 종료 시 감시자/타이머 정리.

**웹 `HostApi`**

- `events.subscribe(moduleId, type, fn)`: 위 SSE 이벤트를 받는다.
- `appForFile(path)`.
- 창 간 드래그 프로토콜(`deskDragMove`, `deskDragEnd`, `useDeskDropTarget`)은 ADR 014에 적는다.

**기타**

- `/api/*`의 `Cache-Control: no-store`는 응답에 값이 없을 때만 붙인다. 썸네일은 `private, max-age=3600`을 쓴다.

## 결과

- 모듈은 여전히 DB/세션/시크릿 테이블을 직접 만지지 않는다. 모든 접근은 컨텍스트를 거친다.
- 재인증 판단은 gateway에만 있다. 모듈은 헤더 하나만 확인하면 되고, 위조 헤더는 통합 테스트(`modules-v2.integration.test.ts`)로 막는다.
- SSE 이벤트는 단일 사용자 전제라 모든 연결에 브로드캐스트한다. gateway를 여러 프로세스로 늘리면 Postgres LISTEN/NOTIFY로 옮겨야 한다 (ADR 007과 같은 조건).
