// @rjsf/core의 getTestRegistry(테스트 전용)가 @rjsf/validator-ajv8을 import한다.
// ajv는 new Function을 써서 CSP와 맞지 않으므로 설치하지 않고 빈 모듈로 바꾼다 (ADR 010).
// 실제 폼 검증은 modules/settings/web/csp-validator.ts가 한다.
const unavailable = () => {
  throw new Error("@rjsf/validator-ajv8 is not bundled (CSP). Use CspSafeValidator.");
};

export const customizeValidator = unavailable;
export const createPrecompiledValidator = unavailable;
export default new Proxy({}, { get: unavailable });
