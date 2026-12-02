# AGENTS.md

이 레포에서 작업하는 코딩 에이전트와 사람을 위한 지침입니다. 사양은 `SPEC.md`, 작업 목록은 `TASK.md`, 결정 기록은 `docs/adr/`와 `docs/decisions.md`에 있습니다.

## 구조

```
apps/gateway   Hono API 서버 (Node 네이티브 TS 실행, 빌드 없음)
apps/web       React 셸 (Vite)
packages/*     shared(zod/에러), db(Drizzle), module-sdk, llm, ui
modules/*      기능 모듈 (manifest.ts + server/ + web/)
services/*     별도 컨테이너 이미지 (terminal, kdeconnect)
infra/         compose.yaml, compose.dev.yaml, .env.example
docs/adr/      아키텍처 결정 기록
```

## 명령

| 명령                                | 내용                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------ |
| `pnpm install`                      | 의존성 설치 (pnpm 12, Node 24.12+)                                             |
| `pnpm typecheck`                    | 전 패키지 `tsc` (TypeScript 7)                                                 |
| `pnpm lint`                         | oxlint, 타입 인식 규칙 포함, 경고도 실패                                       |
| `pnpm format` / `pnpm format:check` | oxfmt                                                                          |
| `pnpm test`                         | Vitest (워크스페이스 전체). `TEST_DATABASE_URL`이 있으면 DB 통합 테스트도 실행 |
| `pnpm test:e2e`                     | Playwright (실행 중인 인스턴스 대상, `E2E_BASE_URL`)                           |
| `pnpm db:generate`                  | Drizzle 마이그레이션 생성                                                      |
| `pnpm cli <cmd>`                    | gateway CLI                                                                    |

개발 환경: `cd infra && docker compose -f compose.yaml -f compose.dev.yaml up --watch` (웹 :5173, API :8080).

**PR 전에 반드시 통과**: `pnpm typecheck && pnpm lint && pnpm format:check && pnpm test`

## 코딩 규칙 (SPEC 10절 요약)

1. **한 번에 한 단계, 한 모듈.** 작은 단위로 커밋한다. 커밋 메시지는 Conventional Commits 형식이고 TASK ID를 적는다.
   - 예: `feat(gateway): add /api/health (T0.15)`, `fix(files): reject symlink outside root (T2.1)`
   - type: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `build`, `ci`, `perf`
2. **새 의존성**은 유지보수 상태(최근 릴리스, 이슈)를 확인하고 선택 이유를 ADR이나 PR에 남긴다. 버전은 정확히 고정한다.
3. **외부 경계는 전부 zod로 검증**한다: HTTP 입력(`@hono/zod-validator`), DAV/IMAP/OAuth 응답, 설정, 환경변수.
4. **보안 민감 로직**(경로 검증, 인증, 패스워드/패스키, HTML 정화, 도구 승인, 토큰 처리, TASK의 🔒 항목)은 단위 테스트 없이 머지하지 않는다.
5. **시크릿**을 로그, 에러 메시지, 클라이언트 응답에 넣지 않는다. 에러 메시지에는 키 이름만 쓰고 값은 쓰지 않는다.
6. **LLM 호출은 `packages/llm`을 통해서만** 한다. `@ai-sdk/*` provider와 벤더 SDK는 그 밖에서 import하면 lint가 실패한다.
7. **`[확인 필요]`(TASK의 🔍)** 항목은 구현 전에 조사하고 `docs/adr/NNN-title.md`에 기록한다. 해결이 안 되면 멈추고 사용자에게 묻는다.
8. **되돌리기 어려운 동작**(파일 삭제, 메일 발송, 마이그레이션)은 확인 단계를 거친다. 개발 중에 실제 계정으로 테스트하지 않는다 (테스트 계정이나 목 사용).
9. **외부 식별자**(파일 경로, 메일 ID, 폴더명)는 그대로 믿지 않고 정규화/검증한다.

## TypeScript 관례 (ADR 004)

- `any` 금지. `unknown`과 zod로 좁힌다.
- `enum`, 파라미터 프로퍼티, `namespace` 금지 (`erasableSyntaxOnly`, Node 타입 제거 실행용). `as const` 객체와 유니온 타입을 쓴다.
- 상대 import에는 `.ts`/`.tsx` 확장자를 붙인다. 타입만 가져올 때는 `import type`을 쓴다.
- 내부 패키지는 빌드하지 않는다. `exports`가 `src/*.ts`를 가리킨다.

## Gateway 관례 (SPEC 5.1)

- 라우트는 체이닝으로 정의해 `AppType`을 유지한다. 웹은 `hc<AppType>`으로 호출한다.
- 에러 응답은 항상 `{ error: { code, message } }`. `@desk/shared`의 `AppError`와 `ErrorCode`를 쓴다.
- 장시간 작업은 job ID를 반환하고 진행 상황을 SSE로 보낸다. 작업 큐는 pg-boss다 (ADR 003).
- DB 스키마를 바꾸면 `pnpm db:generate`로 마이그레이션을 만든다. 마이그레이션은 기동 시 자동 실행된다.

## ADR

`docs/adr/template.md`를 복사해 다음 번호로 만든다. 채택한 ADR은 고치지 않고 새 ADR로 대체한다. 모듈 매니페스트 필드를 바꿀 때는 ADR이 필요하다.
