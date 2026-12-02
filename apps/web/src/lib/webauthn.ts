import { apiRequest } from "@desk/module-sdk/web";
import {
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { z } from "zod";

// 패스키 브라우저 쪽 흐름. 서버 검증은 gateway가 한다.

const hasChallenge = (v: unknown) => typeof v === "object" && v !== null && "challenge" in v;
const creationOptions = z.custom<PublicKeyCredentialCreationOptionsJSON>(hasChallenge);
const requestOptions = z.custom<PublicKeyCredentialRequestOptionsJSON>(hasChallenge);

/** 등록: `${base}/options` → 브라우저 → `${base}/verify` */
export async function registerPasskey(base: string, name?: string): Promise<void> {
  const optionsJSON = await apiRequest(`${base}/options`, {
    method: "POST",
    schema: creationOptions,
  });
  const response = await startRegistration({ optionsJSON });
  await apiRequest(`${base}/verify`, {
    method: "POST",
    body: { response, ...(name ? { name } : {}) },
  });
}

/** 인증(로그인/재인증) */
export async function authenticatePasskey<T>(base: string, schema: z.ZodType<T>): Promise<T> {
  const optionsJSON = await apiRequest(`${base}/options`, {
    method: "POST",
    schema: requestOptions,
  });
  const response = await startAuthentication({ optionsJSON });
  return apiRequest(`${base}/verify`, { method: "POST", body: { response }, schema });
}

/** 사용자가 취소했을 때의 브라우저 에러는 조용히 넘긴다 */
export function isUserCancel(err: unknown): boolean {
  return err instanceof Error && (err.name === "NotAllowedError" || err.name === "AbortError");
}

export function describeError(err: unknown): string {
  if (isUserCancel(err)) return "취소되었습니다";
  return err instanceof Error ? err.message : String(err);
}
