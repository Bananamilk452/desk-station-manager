# 006. 모듈 매니페스트는 안정 계약이다 (서버/웹 분리, zod 설정 스키마)

- 상태: 채택
- 날짜: 2026-12-02
- 관련: SPEC 5.2, 5.3, TASK T1.32~T1.37, T1.41

## 배경

SPEC 5.2는 `ModuleManifest` 인터페이스 하나에 `app.entry`(React 컴포넌트 로더), `settings.schema: JSONSchema7`, `searchSources`, `agentTools`, `health`를 모두 둔다. 그대로 구현하면 gateway(Node, 빌드 없음)가 매니페스트를 import할 때 웹 코드(.tsx)를 타입체크/로드해야 하고, 설정 값 검증을 JSON Schema 검증기(ajv)로 해야 한다.

## 결정

1. **매니페스트는 안정 계약이다.** 필드를 추가/변경/삭제할 때는 새 ADR을 남긴다. `MODULE_SDK_API_VERSION`(현재 1)을 함께 올린다.
2. 모듈 구조는 `modules/<id>/manifest.ts` + `server/index.ts` + `web/index.ts`이고, SPEC의 `ModuleManifest`는 세 부분의 합으로 구현한다.
   - `@desk/module-sdk` (`defineModule`): 직렬화 가능한 공통 부분. `id`, `name`, `version`, `icon`, `description`, `app.{defaultSize,minSize,singleton}`, `settings`, `actions`, `notifications`.
   - `@desk/module-sdk/server` (`defineServerModule`): `routes`(fetch 핸들러, `/api/modules/<id>/*`에 마운트), `searchSources`, `agentTools`, `health`, `onSettingsChange`, `init`. 모든 콜백은 `ModuleContext`(notify, getSettings, getSecret, audit, logger)를 받는다. 모듈은 DB/시크릿 테이블에 직접 접근하지 않는다.
   - `@desk/module-sdk/web` (`defineWebModule`): `entry`(React.lazy 로더). 셸이 주는 `HostApi`(재인증, 토스트, 앱 열기, 테마, Push, 패스키 등록)를 `useHost()`로 쓴다.
3. **설정 스키마의 원본은 zod**다 (`settings.schema: z.ZodObject`). gateway는 이 스키마로 저장 전에 검증하고(SPEC 10절 3항), `GET /api/modules`에는 `z.toJSONSchema()`로 바꾼 JSON Schema를 넣는다. 웹은 그 JSON Schema로 폼을 만든다(ADR 010). 필드 제목/설명은 `.meta({ title, description })`로 붙인다.
4. ID 규칙: 모듈 ID `^[a-z][a-z0-9-]{1,31}$`. 알림 카테고리와 액션 ID는 `<moduleId>.<name>`이어야 한다(로드 시 검사).
5. 모듈 등록은 정적 목록이다: gateway `src/modules/installed.ts`, 웹 `src/modules/registry.ts`. 셸은 서버 목록과 웹 레지스트리에 모두 있는 모듈만 런처에 보여 준다.
6. gateway 내장 모듈(`security`, `notifications`, `shell`)은 같은 매니페스트 형식으로 설정과 알림 카테고리만 선언하고, 런처/`GET /api/modules`에는 나오지 않는다.

## 결과

- gateway는 웹 코드 없이 매니페스트를 읽는다. 웹은 서버 코드(hono 등)를 번들하지 않는다.
- 설정 검증이 서버/클라이언트에서 같은 원본(zod)을 쓴다. JSON Schema로 표현할 수 없는 zod 기능(transform, refine)은 서버에서만 검사된다.
- 외부(서드파티) 모듈을 동적으로 설치하는 기능은 범위 밖이다. 필요해지면 별도 ADR로 다룬다.
