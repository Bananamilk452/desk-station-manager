// Origin 검증 (T1.26). 상태를 바꾸는 요청은 Origin(없으면 Sec-Fetch-Site)이 허용 목록과 맞아야 한다.
// SameSite=Strict 쿠키와 함께 CSRF를 막는다.

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export interface OriginCheckInput {
  method: string;
  origin: string | undefined;
  secFetchSite: string | undefined;
  /** 요청이 들어온 자기 자신의 origin (scheme + Host 헤더) */
  selfOrigin: string;
  /** PUBLIC_ORIGIN 등 추가로 허용할 origin */
  allowedOrigins: readonly string[];
}

export function isOriginAllowed(input: OriginCheckInput): boolean {
  if (SAFE_METHODS.has(input.method.toUpperCase())) return true;
  const allowed = new Set([input.selfOrigin, ...input.allowedOrigins].map(normalizeOrigin));
  if (input.origin !== undefined && input.origin !== "") {
    if (input.origin === "null") return false;
    return allowed.has(normalizeOrigin(input.origin));
  }
  // Origin 헤더가 없는 브라우저 요청은 Sec-Fetch-Site로 판단한다. 둘 다 없으면 비브라우저(CLI 등)로 보고 거부한다.
  return input.secFetchSite === "same-origin";
}

export function normalizeOrigin(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    return value;
  }
}
