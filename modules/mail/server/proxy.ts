import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

// 원격 이미지 프록시 (ADR 024). 정화기가 서명한 주소만 여기까지 온다(routes.ts가 서명을 먼저 검사한다).
// SSRF 방지: http(s)만, 접속하는 순간의 DNS 해석 결과가 사설/루프백/링크 로컬/예약 대역이면 거부한다
// (lookup 훅에서 검사하므로 검사 후 다른 주소로 바뀌는 DNS 재바인딩도 막힌다). 리디렉션은 3번까지, 매번 같은 검사.
// 쿠키/Referer/인증 헤더는 보내지 않는다.

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

export class ProxyError extends Error {
  override name = "ProxyError";
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** 공용 인터넷이 아닌 대역 */
export function defaultBlockList(): net.BlockList {
  const b = new net.BlockList();
  const v4: Array<[string, number]> = [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
  ];
  for (const [a, p] of v4) b.addSubnet(a, p, "ipv4");
  // IPv4 매핑(::ffff:0:0/96)과 NAT64는 BlockList에 넣으면 모든 IPv4가 걸리므로 embeddedV4로 따로 검사한다.
  const v6: Array<[string, number]> = [
    ["::", 128],
    ["::1", 128],
    ["64:ff9b:1::", 48],
    ["100::", 64],
    ["2001::", 32],
    ["2001:db8::", 32],
    ["2002::", 16],
    ["fc00::", 7],
    ["fe80::", 10],
    ["fec0::", 10],
    ["ff00::", 8],
  ];
  for (const [a, p] of v6) b.addSubnet(a, p, "ipv6");
  return b;
}

/** IPv6 → 16비트 그룹 8개 (점 표기 IPv4 꼬리 포함). 형식이 틀리면 null */
function ipv6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase().split("%")[0] ?? "";
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted?.[1] !== undefined) {
    const p = dotted[1].split(".").map(Number);
    if (p.some((n) => n > 255)) return null;
    const hi = (((p[0] ?? 0) << 8) | (p[1] ?? 0)).toString(16);
    const lo = (((p[2] ?? 0) << 8) | (p[3] ?? 0)).toString(16);
    s = `${s.slice(0, -dotted[1].length)}${hi}:${lo}`;
  }
  const [head, tail, extra] = s.split("::");
  if (extra !== undefined) return null;
  const h = head === undefined || head === "" ? [] : head.split(":");
  const t = tail === undefined || tail === "" ? [] : tail.split(":");
  const fill = tail === undefined ? 0 : 8 - h.length - t.length;
  if (fill < 0) return null;
  const groups = [...h, ...Array<string>(fill).fill("0"), ...t].map((g) => Number.parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => g >= 0 && g <= 0xffff) ? groups : null;
}

/** IPv4 매핑(::ffff:a.b.c.d), IPv4 호환, NAT64(64:ff9b::/96) IPv6 주소 안의 IPv4 */
function embeddedV4(ip: string): string | null {
  const g = ipv6Groups(ip);
  if (g === null) return null;
  const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  const mapped = zeros(0, 5) && g[5] === 0xffff;
  const nat64 = g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6);
  if (!mapped && !nat64) return null;
  const a = g[6] ?? 0;
  const b = g[7] ?? 0;
  return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
}

export function isBlockedAddress(ip: string, list: net.BlockList): boolean {
  const family = net.isIP(ip);
  if (family === 0) return true;
  if (family === 4) return list.check(ip, "ipv4");
  const v4 = embeddedV4(ip);
  if (v4 !== null && list.check(v4, "ipv4")) return true;
  return list.check(ip, "ipv6");
}

type LookupAll = (host: string) => Promise<Array<{ address: string; family: number }>>;

export interface ProxyDeps {
  lookup?: LookupAll;
  blockList?: net.BlockList;
}

const systemLookup: LookupAll = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

/** http(s).request의 lookup 훅: 해석한 주소 중 하나라도 막힌 대역이면 접속하지 않는다 */
function guardedLookup(lookupAll: LookupAll, list: net.BlockList): net.LookupFunction {
  return (hostname, options, callback) => {
    lookupAll(hostname)
      .then((addrs) => {
        if (addrs.length === 0) throw new ProxyError(502, "주소를 찾을 수 없습니다");
        if (addrs.some((a) => isBlockedAddress(a.address, list)))
          throw new ProxyError(403, "내부망 주소로는 접속할 수 없습니다");
        const first = addrs[0];
        if (first === undefined) throw new ProxyError(502, "주소를 찾을 수 없습니다");
        if (typeof options === "object" && options.all === true) callback(null, addrs);
        else callback(null, first.address, first.family);
      })
      .catch((err: unknown) =>
        callback(err instanceof Error ? err : new Error("lookup failed"), "", 4),
      );
  };
}

function checkUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ProxyError(400, "주소 형식이 올바르지 않습니다");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:")
    throw new ProxyError(400, "http(s) 주소만 가져올 수 있습니다");
  if (u.username !== "" || u.password !== "")
    throw new ProxyError(400, "주소에 자격증명이 있습니다");
  const port = u.port === "" ? null : Number(u.port);
  if (port !== null && port !== 80 && port !== 443 && port < 1024)
    throw new ProxyError(400, "허용하지 않는 포트입니다");
  // IP 리터럴은 lookup 훅을 거치지 않으므로 여기서 검사한다
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) !== 0 && isBlockedAddress(host, defaultBlockList()))
    throw new ProxyError(403, "내부망 주소로는 접속할 수 없습니다");
  return u;
}

export interface ProxiedImage {
  contentType: string;
  body: Buffer;
}

const IMAGE_TYPE = /^image\/(png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)$/;

function requestOnce(
  u: URL,
  deps: Required<ProxyDeps>,
): Promise<{ status: number; location: string | null; type: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(host) !== 0 && isBlockedAddress(host, deps.blockList)) {
      reject(new ProxyError(403, "내부망 주소로는 접속할 수 없습니다"));
      return;
    }
    const mod = u.protocol === "https:" ? https : http;
    const req = mod.request(
      u,
      {
        method: "GET",
        // 연결을 재사용하지 않는다: 요청마다 lookup 훅(주소 검사)을 반드시 거친다
        agent: false,
        lookup: guardedLookup(deps.lookup, deps.blockList),
        headers: { accept: "image/*", "user-agent": "DeskStation-ImageProxy/1.0" },
        timeout: TIMEOUT_MS,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = typeof res.headers.location === "string" ? res.headers.location : null;
        const type = (res.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
        if (status >= 300 && status < 400) {
          res.resume();
          resolve({ status, location, type, body: Buffer.alloc(0) });
          return;
        }
        const declared = Number(res.headers["content-length"] ?? 0);
        if (declared > MAX_IMAGE_BYTES) {
          res.destroy();
          reject(new ProxyError(413, "이미지가 너무 큽니다"));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_IMAGE_BYTES) {
            res.destroy();
            reject(new ProxyError(413, "이미지가 너무 큽니다"));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => resolve({ status, location, type, body: Buffer.concat(chunks) }));
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new ProxyError(504, "시간 초과")));
    req.on("error", (err) =>
      reject(err instanceof ProxyError ? err : new ProxyError(502, "가져오지 못했습니다")),
    );
    req.end();
  });
}

export async function fetchRemoteImage(url: string, deps: ProxyDeps = {}): Promise<ProxiedImage> {
  const full: Required<ProxyDeps> = {
    lookup: deps.lookup ?? systemLookup,
    blockList: deps.blockList ?? defaultBlockList(),
  };
  let current = checkUrl(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await requestOnce(current, full);
    if (res.status >= 300 && res.status < 400) {
      if (res.location === null) throw new ProxyError(502, "리디렉션 주소가 없습니다");
      current = checkUrl(new URL(res.location, current).toString());
      continue;
    }
    if (res.status !== 200) throw new ProxyError(502, `원격 서버 응답 ${res.status}`);
    if (!IMAGE_TYPE.test(res.type)) throw new ProxyError(415, "이미지가 아닙니다");
    return { contentType: res.type, body: res.body };
  }
  throw new ProxyError(508, "리디렉션이 너무 많습니다");
}
