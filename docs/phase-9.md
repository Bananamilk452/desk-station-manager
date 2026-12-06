# 9단계 정리: 다듬기 (PWA, 성능, 핵심 흐름 E2E)

완료 기준(TASK/SPEC 9절): PWA로 설치되고 핵심 흐름 E2E가 통과한다. (v7: 백업과 배포는 14단계로 이동, T9.8 MCP 서버 엔드포인트는 이번 단계에서 하지 않음)

- PWA, 성능 결정: [ADR 042](adr/042-pwa-and-performance.md)
- 설치/운영: [install.md](install.md) "앱으로 설치 (9단계)"

## 확인 방법

| 기준                                                                                                  | 자동 검증                                                                            | 화면 (`docs/screenshots/phase-9/`) |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------- |
| 매니페스트(standalone, 192/512/maskable 아이콘), Service Worker 제어, Chromium 설치 가능 검사(CDP)    | `e2e/core/core.spec.ts` PWA                                                          | `01`                               |
| 앱 셸 캐시: 이번 빌드의 셸만 미리 받고, 이전 버전 캐시는 지운다                                       | E2E PWA, `apps/web/src/sw.test.ts`, `apps/web/build/build.test.ts`                   | -                                  |
| 🔒 SW는 `/api`, `/dav`, `/s/`, GET 외, 다른 origin을 건드리지 않는다. 알림 링크는 같은 origin 경로만  | `sw.test.ts`                                                                         | -                                  |
| 오프라인: 캐시한 셸이 열리고 "오프라인입니다", 연결되면 바탕화면으로 돌아온다                         | E2E PWA, `sw.test.ts`(네트워크 실패/502 → 셸)                                        | `02`                               |
| 설치 안내(설정 > 일반): 보안 컨텍스트/오프라인 셸/설치 상태, 브라우저별 방법, 새 버전 업데이트        | E2E PWA                                                                              | `01`                               |
| 정적 파일: 해시 자산 1년 immutable + br/gz, `sw.js`/`index.html` no-cache, 없는 자산은 404(HTML 아님) | E2E PWA, `apps/gateway/src/static.test.ts`                                           | -                                  |
| 첫 화면 JS 예산(gzip 160 kB), 엔트리 패키지별 크기 보고                                               | CI `Web bundle budget`, `build.test.ts`                                              | -                                  |
| 쿼리 인덱스: 알림/메일 커서가 인덱스 조건으로 쓰이고, 같은 시각 행도 빠짐없이 페이지가 넘어간다       | `notifications/service.integration.test.ts`, `mail/server/store.integration.test.ts` | -                                  |
| 핵심 흐름: 마법사 → 로그인 → 창 2개 → 파일 업로드(작업 패널) → 에이전트 쓰기 도구 승인 후 실행        | `e2e/core/core.spec.ts`                                                              | `03`, `04`                         |

핵심 흐름은 새로 설치한 인스턴스에서 돈다: `docker compose -f compose.yaml -f compose.e2e.yaml up -d` 후 `pnpm test:e2e:core`.
같은 인스턴스에서 다시 돌리면 마법사만 건너뛴다(로컬). CI는 새 스택에서 핵심 흐름을 먼저 돌리고, 볼륨을 지운 뒤 단계별 spec(`pnpm test:e2e`)을 돌린다.

## 구성 요약

- **PWA** (T9.1): `apps/web/public/manifest.webmanifest`, 아이콘(`public/icons/`, `scripts/generate-pwa-icons.ts`), `index.html` 메타(테마 색, apple-touch-icon).
  `public/sw.js`에 앱 셸 캐시(화면 이동 네트워크 우선 → 셸, `/assets/` 캐시 우선, 아이콘 SWR), 빌드 플러그인 `build/sw-precache.ts`가 셸 목록/버전을 넣는다.
  `src/lib/pwa.ts`(설치 프롬프트, 업데이트 감지/적용, 오래된 청크 새로고침), 오프라인 배너/새 버전 토스트(`shell/PwaStatus.tsx`), 오프라인 화면(`shell/RouteError.tsx`), 설정 > 일반 "앱으로 설치".
  HostApi에 `pwa`(`PwaState`)를 더했다.
- **성능** (T9.2): 경로별 `lazyRouteComponent`와 스포트라이트 지연 로드(첫 화면 JS 837 → 436 kB, gzip 261 → 136 kB), `build/bundle-report.ts`(보고/예산), `build/precompress.ts` + gateway `precompressed`/캐시 헤더.
  `@tanstack/react-virtual`로 메모 트리, 연락처 목록, 파일 열 보기, 휴지통 가상화. 인덱스 마이그레이션 `0006_phase9_query_indexes`와 알림/메일 행 비교 커서.
- **E2E** (T9.6): Playwright 프로젝트 `chromium`(단계별)과 `core`(핵심 흐름)로 나눴다. `pnpm test:e2e`는 단계별만 돈다.

## 새 의존성

없음. `@tanstack/react-virtual` 3.14.31을 notes/contacts 모듈에도 추가했다(files/mail과 같은 버전).

## 남은 일 / 다음 단계로 넘긴 것

- T9.8 MCP 서버 엔드포인트(선택): 토큰 테이블(T13.12 `api_tokens`)과 승인 대기 흐름이 필요해 후속으로 남겼다.
- T9.3~T9.5, T9.7은 v7에서 14단계(T14.x)로 옮겨졌다.
- 가상화하지 않은 목록: 에이전트 긴 대화(서버가 이벤트 전체를 보냄), 연락처 가져오기 미리보기(최대 5천 행), 문자 대화 목록(1천 초과 시 게이트웨이 스키마 오류).
- 알림 센터/에이전트 대화 목록/메모리 패널은 50개까지만 보이고 "더 보기"가 없다. `audit_log`·`notifications`·`llm_usage`·`agent_runs` 보존(정리) 작업이 없다.
- 데이터 오프라인 읽기(캐시한 메일/노트), 13단계 공유 타깃(`share_target`) 가로채기는 이 SW 위에 더한다.
- 실제 iOS/Android 기기 설치는 확인하지 않았다(Chromium CDP 설치 가능 검사, 헤드리스 오프라인만). 처음 설치할 때 확인할 것: 아이콘(maskable), 상태 표시줄 색, iOS 홈 화면 Push.
