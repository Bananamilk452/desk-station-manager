import { BlockList, isIP } from "node:net";

// IP allowlist (T1.27, SPEC 6.4). 기본은 사설망/루프백만 허용한다.
export const DEFAULT_ALLOWLIST = [
  "127.0.0.0/8",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "169.254.0.0/16",
  "::1/128",
  "fc00::/7",
  "fe80::/10",
] as const;

/** `::ffff:192.168.0.1` 같은 IPv4-mapped 주소와 zone(`%eth0`)을 정리한다. */
export function normalizeIp(raw: string): string | null {
  let ip = raw.trim();
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);
  const zone = ip.indexOf("%");
  if (zone !== -1) ip = ip.slice(0, zone);
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped?.[1] !== undefined) ip = mapped[1];
  return isIP(ip) === 0 ? null : ip.toLowerCase();
}

export interface ParsedCidr {
  address: string;
  prefix: number;
  family: "ipv4" | "ipv6";
}

/** `1.2.3.4`, `1.2.3.0/24`, `fd00::/8` 형식. 틀리면 null */
export function parseCidr(entry: string): ParsedCidr | null {
  const [addrRaw, prefixRaw, extra] = entry.trim().split("/");
  if (addrRaw === undefined || extra !== undefined) return null;
  const address = normalizeIp(addrRaw);
  if (address === null) return null;
  const family = isIP(address) === 4 ? "ipv4" : "ipv6";
  const max = family === "ipv4" ? 32 : 128;
  if (prefixRaw === undefined) return { address, prefix: max, family };
  if (!/^\d{1,3}$/.test(prefixRaw)) return null;
  const prefix = Number(prefixRaw);
  if (prefix > max) return null;
  return { address, prefix, family };
}

export interface IpAllowlist {
  allows: (ip: string | null | undefined) => boolean;
  entries: readonly string[];
}

export function createAllowlist(entries: readonly string[]): IpAllowlist {
  const list = new BlockList();
  for (const e of entries) {
    const c = parseCidr(e);
    if (c === null) throw new Error(`IP allowlist 항목 형식 오류: ${e}`);
    list.addSubnet(c.address, c.prefix, c.family);
  }
  return {
    entries,
    allows: (ip) => {
      if (ip === null || ip === undefined) return false;
      const n = normalizeIp(ip);
      if (n === null) return false;
      return list.check(n, isIP(n) === 4 ? "ipv4" : "ipv6");
    },
  };
}

/**
 * 클라이언트 IP. 프록시를 신뢰할 때(TRUST_PROXY)만 X-Forwarded-For의 가장 오른쪽(가장 가까운 프록시가 붙인) 값을 쓴다.
 */
export function resolveClientIp(
  socketIp: string | undefined,
  forwardedFor: string | undefined,
  trustProxy: boolean,
): string | null {
  if (trustProxy && forwardedFor !== undefined && forwardedFor.trim() !== "") {
    const parts = forwardedFor
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const last = parts.at(-1);
    if (last !== undefined) {
      const n = normalizeIp(last);
      if (n !== null) return n;
    }
  }
  return socketIp === undefined ? null : normalizeIp(socketIp);
}
