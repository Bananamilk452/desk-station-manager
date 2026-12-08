# 13단계 정리: 모바일 셸 + PWA 공유 타깃

완료 기준(TASK 13단계): 폰에서 앱을 전체 화면으로 쓰고 하단 내비게이션으로 전환한다. 안드로이드 "공유"로 링크/텍스트/이미지를 노트, 파일, 할 일, 에이전트에 저장하고, iOS 단축어로 `/api/capture`에 메모를 보낸다.

- Q8 답변(2026-12-07): 안드로이드와 iOS **둘 다** (`docs/decisions.md`)
- 모듈 SDK v10(`app.mobile`, `shareTargets`/`shareHandlers`/`shareOptions`, HostApi `shell`/`back`/`refresh`): [ADR 052](adr/052-module-sdk-v10-mobile-share-targets.md)
- 공유 타깃(R25)과 빠른 메모/API 토큰: [ADR 053](adr/053-share-target-and-capture.md)

## 확인 방법

| 기준                                                                                                                     | 자동 검증                                                      | 화면 (`docs/screenshots/phase-13/`) |
| ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- | ----------------------------------- |
| SDK v10: `app.mobile`, 공유 타깃 ID/형식/상한 검사와 직렬화, MIME 와일드카드                                             | `packages/module-sdk/src/v10.test.ts`                          | -                                   |
| 셸 자동 선택(768px 미만/터치 전용), 설정으로 강제, 기기별 저장                                                           | `shell/mobile/mobile.test.ts`, E2E 1, 9                        | `01`                                |
| 하단 내비게이션 4 + 더보기, 고정 앱 편집(기기별), 최근 앱(상태 유지, 메모리에 맞춰 언마운트)                             | `mobile.test.ts`, E2E 3                                        | `05`                                |
| 뒤로 가기: 앱 안 단계와 셸 단계를 히스토리와 맞춤, 비동기 back 중 쌓인 단계 보존, 닫힌 단계 자리 건너뛰기                | `shell/back.test.ts`, E2E 2, 4                                 | `02`, `03`                          |
| 앱별 좁은 레이아웃: mail, notes, tasks, calendar(주간 목록), files(터치 목록), agent, settings, 알림 센터, 홈(목록형)    | E2E 2~4, 8                                                     | `02`~`04`                           |
| 시트형 다이얼로그(640px 미만), 안전 영역, 가상 키보드(--vvh), 당겨서 새로고침                                            | E2E 4                                                          | `06`                                |
| 🔒 공유 POST는 Service Worker가 IndexedDB에 보관 → `/share`. 서버 직접 쓰기 없음, 만료 삭제, SW 없으면 303 안내만        | `apps/web/src/sw.test.ts`, 통합 테스트, E2E 5, 7               | `07`                                |
| `/share`: 저장 위치(매니페스트 + 핸들러), 옵션, 최근 선택, 받지 않는 형식 표시                                           | `mobile.test.ts`(맞춤 규칙), E2E 5, 6                          | `07`, `08`                          |
| 🔒 저장: 폴더 검증/이름 정리/덮어쓰기 없음, 크기·개수 상한, `javascript:` 링크 거부, 에이전트는 untrusted + tainted      | `capture/tokens.test.ts`, `routes/capture.integration.test.ts` | -                                   |
| 🔒 API 토큰: 재인증 발급, 1회 표시, 해시 저장, 범위 capture(DB 제약), 폐기, 감사 로그                                    | 통합 테스트, E2E 8                                             | `09`                                |
| 🔒 `/api/capture`: Bearer만, 다른 API 불가, zod(strict), 받은 메모/받은 할 일/폴더, 에이전트 없음, 허용 대역, rate limit | 통합 테스트, E2E 8                                             | `10`                                |

E2E: `docker compose -f compose.yaml -f compose.e2e.yaml up -d` 후 `pnpm test:e2e`(phase13은 `chromium-late`, Pixel 7 뷰포트). 공유 시트는 브라우저 밖이라 같은 multipart POST(`/share-target`)를 페이지에서 보내 Service Worker가 받게 한다.

### 실제 폰으로 하는 최종 확인 (HTTPS 공개 주소 필요)

1. **안드로이드** (Chrome): 주소 접속 → 설치 → 다른 앱(브라우저, 갤러리)에서 공유 → Desk → 저장 위치 고르기. 로그아웃 상태에서 공유하면 로그인 뒤 `/share`로 돌아오는지, 1시간 뒤 보관 내용이 지워지는지 본다.
2. **iOS**: 설정 > 빠른 메모·공유에서 토큰 발급 → 단축어 "URL의 콘텐츠 가져오기"(POST, `Authorization: Bearer`, JSON `kind=note`) → 공유 시트에서 단축어 실행 → 받은 메모 확인. 데이터망에서 쓰려면 빠른 메모 허용 대역을 넓히거나 프록시에서 `/api/capture`만 연다.

## 구성 요약

- **gateway**
  - `share-target/service.ts`(거르기/옵션 검증/감사), `share-target/multipart.ts`(Content-Length 선검사), `share-target/agent.ts`(에이전트 코어 핸들러)
  - `capture/tokens.ts`, `capture/service.ts`, `capture/route.ts`(공개 `POST /api/capture`)
  - API `/api/share-targets`(목록, 저장), `/api/tokens`(목록, 발급(재인증), 폐기, `/capture` 안내 정보), `POST /share-target`(SW 없을 때 303)
  - 코어 모듈 `capture`(받는 위치, 크기 상한, 허용 대역), `share-target`(기기별 최근 선택), `shell`에 `shellMode`/`mobilePinned`
  - 테이블 `api_tokens`(0010), 에이전트 `start(text, { tainted, title })`
- **모듈**: 저장 핸들러 `files.save`, `notes.note`, `tasks.task`(+ 코어 `agent.chat`), 옵션 편집기 4개, 좁은 레이아웃(mail, notes, tasks, calendar, files, agent, settings)
- **웹**: `shell/mobile/`(MobileShell, MoreSheet, rules), `shell/back.ts`, `shell/shell-kind.ts`, `shell/refresh.ts`, `share/`(SharePage, IndexedDB 보관함, 맞춤 규칙), SW 공유 가로채기, 매니페스트 `share_target`, 설정 "빠른 메모·공유"와 "화면 구성"
- **ui**: `pt-safe`/`pb-safe`/`h-visual`/`touch-target`, `useVirtualKeyboard`, `PullToRefresh`, 시트형 `DialogContent`

## 새 의존성

없음.

## 남은 일 / 다음 단계로 넘긴 것

- 실제 안드로이드/iOS 기기 확인은 HTTPS 공개 주소에서 위 절차로 한다(개발 환경은 목/브라우저 시뮬레이션).
- ~~`basic` 앱(터미널, 모니터, 자동화, 연락처, 연결된 계정, LLM 설정, 폰 연결)은 좁은 레이아웃 없이 안내만 붙는다.~~ 후속 작업으로 모든 앱이 `mobile: "full"`이 되었다 (백업, 데모 앱 포함. 터미널은 좁은 화면에서 보조 키 줄(Ctrl, Esc, Tab, 화살표)을 띄운다). 실제 기기 확인은 아직 하지 않았다.
- 메일 작성기와 이벤트 편집기 같은 긴 폼은 시트 안에서 스크롤한다(전용 전체 화면 편집기는 없음).
- 공유 링크 제목 미리보기는 하지 않는다(ADR 053).
- `versions.integration.test.ts`의 prune 테스트가 전체 테스트를 병렬로 돌릴 때 가끔 느려 실패한다(단독 실행은 통과). 이번 단계와 무관하다.
