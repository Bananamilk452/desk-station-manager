// 보안 헤더 (T1.26, SPEC 6.4). 웹 셸과 API 응답 모두에 붙인다.

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  // Radix/Tailwind가 런타임에 style 속성을 쓰므로 style-src만 'unsafe-inline'을 허용한다.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-src 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

export function securityHeaders(opts: { https: boolean }): Record<string, string> {
  const h: Record<string, string> = {
    "Content-Security-Policy": CONTENT_SECURITY_POLICY,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  };
  // HSTS는 실제 HTTPS 응답에만 붙인다 (HTTP에 붙이면 브라우저가 무시하고, localhost를 묶어 버리면 개발이 불편하다).
  if (opts.https) h["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  return h;
}
