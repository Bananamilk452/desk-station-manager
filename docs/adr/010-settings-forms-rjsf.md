# 010. 설정 폼 자동 생성: @rjsf/core + CSP 안전 검증기

- 상태: 채택
- 날짜: 2026-12-02
- 관련: SPEC 5.3, TASK T1.41, T1.42

## 배경

모듈 설정 UI는 JSON Schema에서 자동 생성한다(`@rjsf/core` 또는 JSON Forms 중 선택). 동시에 CSP는 `script-src 'self'`이고 `unsafe-eval`을 허용하지 않는다(ADR 007).

## 조사 결과 (2026-12-02)

- `@rjsf/core` 6.11.0 (2026-09, React 19 지원, 6.11.1은 설치 정책상 너무 최근이라 보류). 검증기는 교체 가능한 `ValidatorType` 인터페이스다.
- 공식 검증기 `@rjsf/validator-ajv8`와 JSON Forms 모두 ajv를 쓴다. ajv는 스키마를 `new Function`으로 컴파일하므로 `unsafe-eval` 없이는 동작하지 않는다. 미리 컴파일하는 방식은 런타임에 들어오는 매니페스트 스키마에 맞지 않는다.
- `@rjsf/core`의 `getTestRegistry`(테스트 전용)가 `@rjsf/validator-ajv8`을 정적으로 import해서 번들 시 해석 오류가 난다.

## 결정

- **@rjsf/core + @rjsf/utils 6.11.0**을 쓰고, 검증기는 직접 만든 `CspSafeValidator`(`modules/settings/web/csp-validator.ts`)를 쓴다. type, required, enum, const, min/maxLength(grapheme 기준), pattern, minimum/maximum, exclusive*, min/maxItems, items, properties를 검사한다.
- 클라이언트 검증은 즉시 피드백용이다. **최종 검증은 서버의 zod 스키마**가 한다(ADR 006).
- `@rjsf/validator-ajv8`은 설치하지 않고, Vite alias로 빈 모듈(`apps/web/src/lib/rjsf-ajv-stub.ts`)에 연결한다.
- 기본 마크업은 `modules/settings/web/rjsf.css`로 shadcn 토큰에 맞춘다. 시크릿 필드는 폼에서 빼고 별도 입력란(저장 여부만 표시, 보기는 재인증)으로 다룬다.
- 같은 이유로 웹에서는 zod JIT를 끈다(`z.config({ jitless: true })`, `apps/web/src/zod-config.ts`).

## 결과

- 지원하지 않는 JSON Schema 키워드(oneOf/if-then 등)는 클라이언트에서 검사하지 않는다. 서버가 거부하면 토스트로 메시지를 보여 준다.
