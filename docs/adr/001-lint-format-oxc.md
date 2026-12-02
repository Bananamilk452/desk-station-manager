# 001. 린트/포맷: oxlint(타입 인식 포함) + oxfmt

- 상태: 채택
- 날짜: 2026-12-02
- 관련: SPEC 3절, TASK R1, T0.3, T0.4, T0.5

## 배경

SPEC은 oxlint와 oxfmt를 쓰기로 정했지만 타입 인식 규칙, `no-restricted-imports` 지원, oxfmt 성숙도를 확인하라고 했다.

## 조사 결과 (2026-12-02)

- **oxlint 1.96.0** (2026-11-30 릴리스). 릴리스 주기가 짧고 활발하다.
- **타입 인식 린트**: `oxlint-tsgolint`(7.0.2009, typescript-go 기반)을 설치하고 `--type-aware`로 켠다. 공식 문서 기준 typescript-eslint의 타입 인식 규칙 61개 중 59개를 지원한다. 문서의 주의 사항: 규칙 커버리지가 완전하지는 않고, 아주 큰 코드베이스에서는 메모리를 많이 쓸 수 있다.
  - 이 레포에서 실제로 `no-floating-promises`, `no-misused-promises`, `no-unsafe-type-assertion` 등이 동작하는 것을 확인했다.
- **`no-restricted-imports`**: 지원한다. `patterns[].group`에 gitignore 스타일 패턴과 `!` 부정 패턴을 쓸 수 있고, `overrides`로 경로별로 끌 수 있다.
  - 한계: ESLint와 같이 정적 `import`/`export ... from`만 검사한다. `require()`, 동적 `import()`는 검사하지 않는다.
- **oxfmt 0.81.0**: 아직 0.x지만 `--check` 모드, `ignorePatterns`, JSON 설정 파일을 지원한다. Prettier 호환을 목표로 한다.

## 결정

- `pnpm lint` = `oxlint --type-aware --deny-warnings` (경고도 실패로 처리).
- LLM provider/벤더 SDK import 금지는 `.oxlintrc.json`의 `no-restricted-imports`로 처리하고, `packages/llm/**`만 override로 허용한다. `@ai-sdk/react`, `@ai-sdk/provider`, `@ai-sdk/provider-utils`는 provider가 아니므로 허용한다.
- 규칙이 실제로 동작하는지 `scripts/lint-rules.test.ts`로 회귀 테스트한다 (`pnpm test`에 포함). 별도 CI 검사 스크립트는 만들지 않는다.
- 동적 import 우회는 코드 리뷰로 막는다. 문제가 생기면 CI grep 검사를 추가한다.
- `pnpm format` / `pnpm format:check` = `oxfmt` / `oxfmt --check`. `printWidth`는 100.

## 결과

- 타입 인식 린트는 TypeScript 프로젝트 설정(`tsconfig.json`)을 읽으므로 패키지마다 tsconfig가 있어야 한다.
- oxfmt가 0.x라서 버전을 올리면 포맷 차이가 생길 수 있다. 버전을 고정하고, 올릴 때는 `pnpm format`만 하는 커밋을 따로 만든다.
