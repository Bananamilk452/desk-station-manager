import { isIP } from "node:net";

// 외부 서버 URL 검사 (ADR 031, 034). LLM provider baseURL과 원격 MCP 서버 URL에 쓴다.
// - https만 허용. 예외: 사설망/localhost의 http (사용자 LAN의 Ollama, LM Studio 등)
// - compose 내부 서비스 호스트명은 거부 (gateway에서 내부 서비스로 요청을 돌리는 SSRF 방지)
// - URL에 사용자 정보(user:pass@)는 거부 (시크릿은 헤더로)

export const INTERNAL_HOSTNAMES = [
  "postgres",
  "meilisearch",
  "radicale",
  "samba",
  "terminal",
  "kdeconnect",
  "tailscale",
  "docker-proxy",
  "hindsight",
  "hindsight-postgres",
  "docrunner",
  "gateway",
  "worker",
  "backup",
  "caddy",
] as const;

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

function ipv4Parts(host: string): number[] | null {
  if (isIP(host) !== 4) return null;
  return host.split(".").map(Number);
}

/** 사설망/루프백/링크 로컬 주소인가 */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  // Docker Desktop/compose에서 호스트의 Ollama 등에 닿는 이름
  if (host === "host.docker.internal") return true;
  if (host.endsWith(".local") || host.endsWith(".lan") || host.endsWith(".home.arpa")) return true;
  const v4 = ipv4Parts(host);
  if (v4 !== null) {
    const [a = 0, b = 0] = v4;
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (isIP(host) === 6) {
    return (
      host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80")
    );
  }
  return false;
}

export function checkExternalUrl(input: string, opts: { allowInternal?: string[] } = {}): UrlCheck {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, reason: "URL 형식이 올바르지 않습니다" };
  }
  if (url.username !== "" || url.password !== "")
    return { ok: false, reason: "URL에 사용자 이름/비밀번호를 넣을 수 없습니다 (헤더를 쓰세요)" };
  const host = url.hostname.toLowerCase();
  // E2E 전용 예외 (목 서버 호스트명). 운영에서는 비어 있다
  if (
    (opts.allowInternal ?? []).includes(host) &&
    (url.protocol === "http:" || url.protocol === "https:")
  )
    return { ok: true, url };
  if (INTERNAL_HOSTNAMES.some((h) => h === host))
    return { ok: false, reason: "내부 서비스 주소는 쓸 수 없습니다" };
  if (url.protocol === "https:") return { ok: true, url };
  if (url.protocol === "http:" && isPrivateHost(host)) return { ok: true, url };
  if (url.protocol === "http:")
    return {
      ok: false,
      reason: "http는 사설망/localhost 주소에서만 쓸 수 있습니다. https를 쓰세요",
    };
  return { ok: false, reason: "https 주소만 쓸 수 있습니다" };
}
