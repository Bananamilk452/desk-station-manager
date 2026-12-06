# 042. PWA(매니페스트, 앱 셸 캐시, 설치 안내)와 성능 점검(코드 분할, 정적 압축, 목록 가상화, 쿼리 인덱스)

- 상태: 채택
- 날짜: 2026-12-06
- 관련: SPEC 7.15("PWA 설치 지원"), 7.11, TASK T9.1, T9.2, T9.6, ADR 011(Service Worker/Push), ADR 009(창 관리자)

## 배경

9단계 완료 기준은 "PWA로 설치되고 핵심 흐름 E2E가 통과한다"이다. 1단계에서 만든 `sw.js`는 Push만 처리했고 매니페스트가 없었다.
13단계(공유 타깃)가 매니페스트와 Service Worker를 전제로 하므로 여기서 틀을 정한다. 성능은 번들, 코드 분할, 목록 가상화, 쿼리 인덱스를 점검한다.

## 조사 결과 (2026-12-06)

- 첫 화면 JS: 엔트리 청크 하나가 837 kB(gzip 261 kB). 로그인 화면도 바탕화면, 스포트라이트(자연어 날짜 파서 `chrono-node`, 퍼지 검색), 마법사 코드를 모두 받았다.
  앱 창(파일, 메일 등)은 1단계부터 `React.lazy`로 나뉘어 있었다.
- gateway `serveStatic`은 압축 없이 보냈다. 캐시 헤더도 없어 매번 전체를 다시 받았다(조건부 요청만). 리버스 프록시 없이 gateway가 직접 서빙하는 구성(ADR 011 (a))에서 그대로 드러난다.
- 없는 `/assets/*.js` 요청에도 SPA `index.html`(200)을 돌려줬다. Service Worker가 이 응답을 JS 자리에 캐시할 수 있다.
- 목록: 파일 목록/아이콘 보기, 메일 목록만 가상화돼 있었다. 메모 트리(최대 1만 개, 기본 전부 펼침), 연락처 목록(서버 제한 없음), 파일 열 보기와 휴지통(디렉터리 전체)이 제한도 가상화도 없었다.
- 쿼리: `notifications`(목록 정렬 `updated_at`에 인덱스 없음, 안 읽은 개수는 매번 전체 스캔), `agent_approvals`(대기 목록, 알림 ID 조회 전체 스캔), `llm_usage`(모든 LLM 호출 전 월 합계가 테이블을 읽음),
  `mail_messages`(커서가 OR 형태라 인덱스 조건이 안 됨), `audit_log`(action 필터 + id 정렬), `mail_drafts.source_message_id`(FK 인덱스 없음).
  Drizzle의 `.desc()`는 `DESC NULLS LAST`라 `ORDER BY … DESC`(Postgres 기본 `NULLS FIRST`)와 순서가 달라 정렬에 못 쓴다.
- Chromium 설치 조건: HTTPS(또는 localhost), 매니페스트(`name`, `start_url`, `display`, 192/512 아이콘), Service Worker. `Page.getInstallabilityErrors`(CDP)로 자동 검사할 수 있다.
  iOS Safari는 설치 프롬프트 API가 없어 "공유 → 홈 화면에 추가" 안내만 가능하다(iOS Push는 설치한 앱에서만, ADR 011). Firefox 데스크톱은 PWA 설치를 지원하지 않는다.

## 결정

### PWA (T9.1)

1. `apps/web/public/manifest.webmanifest`: `id`/`start_url`/`scope` `/`, `display: standalone`, 사쿠라 색(`theme_color #f6c6d6`, `background_color #fbeff3`),
   아이콘 192/512(any) + 512(maskable) + SVG, 바로 가기(메일/파일/메모/에이전트 → `/app/<id>` 딥링크). iOS용 `apple-touch-icon`(180, 불투명).
   아이콘 PNG는 `apps/web/public/icons/*.svg`에서 `scripts/generate-pwa-icons.ts`(Playwright로 렌더)로 만들어 레포에 넣는다. 새 의존성은 없다.
2. **새 의존성 없이** Service Worker를 직접 유지한다(Workbox/`vite-plugin-pwa` 미사용). 필요한 동작이 작고, Push 처리와 13단계 공유 타깃 가로채기를 같은 파일에서 다뤄야 해서다.
   - 빌드 플러그인 `build/sw-precache.ts`가 `dist/sw.js`의 자리표시자를 이번 빌드의 셸 목록과 버전(내용 해시)으로 바꾼다. 목록이 바뀌면 `sw.js` 바이트가 바뀌어 브라우저가 새 워커를 설치한다.
   - 셸 = 엔트리 + 로그인/바탕화면 경로 청크와 그 정적 import + CSS + 아이콘/매니페스트. 앱 창 청크와 글꼴 서브셋은 넣지 않고 처음 쓸 때 런타임 캐시에 넣는다(설치 시 수 MB를 받지 않게).
   - 캐시 이름 `desk-shell-<버전>`. 활성화 때 이전 버전 캐시를 지운다.
   - 경로별 정책: 화면 이동은 **네트워크 우선**(실패나 502/503/504면 캐시한 `index.html`), `/assets/*`는 캐시 우선(해시 파일), 아이콘/매니페스트는 stale-while-revalidate.
     `/api/`, `/dav/`, `/s/`(11단계 공유 링크), `/.well-known/`, `sw.js`, GET 외 요청, 다른 origin은 **건드리지 않는다**(인증 응답, SSE, 개인 데이터를 캐시하지 않는다).
   - 개발 서버에서는 자리표시자가 `null`이라 캐시하지 않는다.
3. **업데이트**: 새 워커는 바로 넘어가지 않고 기다린다. 셸이 "새 버전이 있습니다 [새로고침]" 토스트를 띄우고, 누르면 `SKIP_WAITING` → `controllerchange` → 새로고침.
   열린 페이지가 이전 버전 청크를 계속 받을 수 있게 하기 위해서다. 1시간마다, 탭이 다시 보일 때 `registration.update()`.
   배포로 예전 청크가 사라져 동적 import가 실패하면(`vite:preloadError`) 10초에 한 번만 새로고침한다.
4. **오프라인**: 캐시한 셸이 열리면 상태 확인(`/api/system/status`, `/api/auth/me`)이 실패하므로 라우터 기본 오류 화면을 "오프라인입니다" 화면으로 둔다. `online` 이벤트에 자동으로 다시 시도한다.
   바탕화면이 열린 뒤 연결이 끊기면 상단 배너. 데이터 자체의 오프라인 사용(캐시한 메일/노트 읽기)은 범위 밖이다.
5. **설치 안내**: 설정 > 일반 "앱으로 설치" 카드. 보안 컨텍스트/오프라인 셸/설치 상태 점검, Chrome/Edge는 `beforeinstallprompt`를 잡아 두었다가 버튼으로, iOS는 공유 메뉴 안내, 나머지는 브라우저별 안내.
   상태는 HostApi `pwa`(`state`/`subscribe`/`install`/`applyUpdate`, `PwaState`)로 모듈에 준다. 매니페스트 필드는 바뀌지 않는다.
6. gateway 정적 응답 캐시 헤더: `/assets/*` 1년 `immutable`, `index.html`·SPA 경로·`sw.js`·매니페스트 `no-cache`, 그 밖의 public 파일 하루.
   확장자가 있는 없는 파일은 `index.html` 대신 404.

### 성능 (T9.2)

1. **코드 분할**: 경로 컴포넌트(마법사, 로그인, OAuth 콜백, 바탕화면)를 `lazyRouteComponent`로 나누고(로드 단계에서 미리 받아 Suspense 깜빡임 없음), 스포트라이트는 처음 열 때 로드한다.
   첫 화면 JS 837 kB → 436 kB(gzip 261 kB → 136 kB).
2. **번들 분석/예산**: 빌드 플러그인 `build/bundle-report.ts`가 매 빌드 첫 화면 JS 크기를 알리고, `BUNDLE_REPORT=1`이면 엔트리의 패키지별 크기와 큰 청크 목록을 출력한다.
   CI는 `BUNDLE_BUDGET=1`로 gzip 160 kB 예산을 넘으면 실패한다.
3. **정적 압축**: 빌드 플러그인 `build/precompress.ts`가 1 KiB 이상 텍스트 파일의 `.br`(품질 11)/`.gz`(레벨 9)를 만들고 gateway가 `serveStatic({ precompressed: true })`로 고른다. 요청마다 압축하지 않는다.
   API JSON 압축은 넣지 않았다(SSE와 섞이고, 프록시 구성에서는 프록시가 한다).
4. **목록 가상화**(`@tanstack/react-virtual` 3.14.31, files/mail과 같은 버전): 메모 트리(평탄화, 접힌 폴더 집합을 위로 올림), 연락처 목록(머리글/행), 파일 열 보기(열마다), 휴지통.
   에이전트 대화 이벤트, 연락처 가져오기 미리보기(최대 5천, 행마다 Select), 문자 대화 목록(최대 1천)은 남겼다(아래).
5. **쿼리 인덱스**(마이그레이션 `0006_phase9_query_indexes`): 정렬 방향과 NULL 순서를 쿼리와 맞추고(`.desc().nullsFirst()`), 커서는 행 비교 `(updated_at, id) < (…)`로 바꿔 인덱스 조건이 되게 했다.
   - `notifications_updated_idx`, 부분 인덱스 `notifications_unread_idx`(`read_at is null`), 쓰지 않던 `notifications_created_idx` 삭제
   - `agent_approvals_pending_idx`(부분, `status = 'pending'`), `agent_approvals_notification_idx`, 유니크 `(run_id, tool_call_id)`와 겹치는 `agent_approvals_run_idx` 삭제
   - `llm_usage_at_cost_idx (at, cost)`: 월 합계를 인덱스만으로 계산
   - `mail_messages_folder_date_idx (folder_id, date desc, id desc)`, 부분 `mail_messages_folder_unread_idx`(`seen = false`)
   - `audit_log_action_id_idx (action, id desc)`, `mail_drafts_source_message_idx`
   - 잘못된 알림 커서는 500 대신 400.

### 핵심 흐름 E2E (T9.6)

- `e2e/core/core.spec.ts`(Playwright 프로젝트 `core`, `pnpm test:e2e:core`): 마법사 → 로그인 → PWA(매니페스트, SW 제어, 셸 캐시, CDP 설치 가능 검사, 압축/캐시 헤더, 오프라인 셸과 복귀) → 창 열기 → 파일 업로드 → 에이전트 승인.
  새 인스턴스 하나로 단계별 spec과 따로 돈다. CI는 새 스택에서 먼저 돌린 뒤 볼륨을 지우고 단계별 spec을 돌린다.

## 결과

- 장점: 설치 가능, 오프라인에서도 셸이 열리고 연결되면 돌아온다. 로그인 화면의 첫 JS가 절반이 됐고 전송량은 brotli로 더 준다. 큰 메모 볼트/연락처에서도 렌더링이 화면 크기만큼만 든다.
- 단점: Service Worker를 직접 유지해야 한다(라우팅 규칙은 `src/sw.test.ts`가 지킨다). 새 버전은 사용자가 새로고침해야 적용된다(기본).
  바탕화면은 로그인 뒤 청크 하나를 더 받는다(셸 캐시와 modulepreload로 대부분 가려진다).
- 남긴 것: 에이전트 긴 대화(서버가 이벤트 전체를 보냄), 연락처 가져오기 미리보기, 문자 대화 목록(1천 초과 시 게이트웨이 스키마 오류)의 가상화/제한.
  여러 폴더 통합 받은편지함은 여전히 정렬이 필요하다. `audit_log`/`notifications`/`llm_usage`/`agent_runs` 보존 정책(정리 작업)은 없다.
- 다시 검토할 조건: 13단계 공유 타깃(`share_target` POST 가로채기를 이 SW에 추가), 데이터 오프라인 읽기를 넣을 때, Workbox 같은 라이브러리가 필요한 복잡도가 될 때.
