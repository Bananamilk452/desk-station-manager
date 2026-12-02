# 004. 런타임과 툴체인: Node 26 네이티브 TS 실행, TypeScript 7, pnpm 12

- 상태: 채택
- 날짜: 2026-12-02
- 관련: SPEC 3절, TASK T0.1, T0.2, T0.6, T0.23

## 배경

모노레포 골격을 만들려면 TypeScript 실행 방식, 패키지 간 참조 방식, 도구 버전을 정해야 한다.

## 조사 결과 (2026-12-02)

- Node.js 현재 LTS: **26.x** (Lithium, 26.14.0). Node 24도 아직 유지보수 LTS다. Node 26에는 corepack이 들어 있지 않다.
- Node는 기본으로 `.ts` 파일의 타입을 제거해 실행할 수 있다. 제약: enum, 파라미터 프로퍼티처럼 지워서 끝나지 않는 문법은 안 되고(`erasableSyntaxOnly`), import에 `.ts` 확장자를 써야 하며, `node_modules` 안의 `.ts`는 실행하지 않는다. pnpm 워크스페이스 링크는 실제 경로(`packages/*`)로 풀리므로 문제없다.
- TypeScript 최신은 **7.0.2**(Go 네이티브 포트)다. `tsc --noEmit` 타입체크는 이 레포에서 정상 동작한다. Vite, Vitest, drizzle-kit은 TS 컴파일러 API를 쓰지 않아서 영향이 없다.
- pnpm 최신은 **12.25.1**이다. 기본값이 보안 쪽으로 바뀌었다: 빌드 스크립트는 승인된 것만 실행(`permissions.<pkg>.build`, 미승인 시 설치 실패), 너무 최근에 나온 버전은 설치 보류(`minimumReleaseAge`), 패키지가 제공하는 에이전트 스킬은 승인 필요.

## 결정

- **실행**: gateway는 빌드 없이 `node src/main.ts`로 실행한다 (개발은 `node --watch`). 번들러가 없으므로 Docker 이미지에는 소스와 운영 의존성을 그대로 넣는다.
- **패키지 참조**: 내부 패키지는 `package.json`의 `exports`가 `./src/*.ts`를 직접 가리킨다 (빌드 없는 내부 패키지). 웹은 Vite가 같은 소스를 번들한다.
- **TS 설정**: `tsconfig.base.json`에서 `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions` + `noEmit`, `moduleResolution: bundler`를 켠다. enum 대신 `as const` 객체와 유니온 타입을 쓴다. `any`는 oxlint `typescript/no-explicit-any`로 막는다.
- **Hono RPC**: 웹은 `@desk/gateway/app`에서 `AppType`을 타입으로만 가져온다. 이 때문에 웹 tsconfig에 `node` 타입을 넣는다.
- **pnpm 12.25.1**: `packageManager`로 고정한다. esbuild 빌드 스크립트만 허용하고 `@tanstack/react-router`의 스킬 연결은 거부한다(`pnpm-workspace.yaml`의 `permissions`).
- **Docker**: `node:26-trixie-slim`. Node 26에는 corepack이 없으므로 `npm i -g pnpm@12.25.1`로 설치한다. 네이티브 모듈 빌드용으로 `python3 make g++`가 있는 단계에서 의존성을 설치한다.
- **Postgres**: 공식 `postgres:18` (18.x 안정판. 19.0은 막 나와서 아직 쓰지 않는다).

## 결과

- TS 7이나 Node 타입 제거에 문제가 생기면 TS 6.x로 내리거나 gateway에 번들 단계(tsdown 등)를 추가하는 것으로 되돌린다.
- 로컬 개발 환경은 Node 24.12 이상과 pnpm 12가 필요하다. corepack을 쓰는 경우 0.36 이상이어야 pnpm 12를 받을 수 있다 (0.31은 pnpm 12의 패키지 구조를 처리하지 못했다).
