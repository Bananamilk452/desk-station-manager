import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { INTERNAL_HOSTNAMES, isPrivateHost } from "@desk/llm";
import { isPublicAddress } from "../agent/web-tools.ts";

// 자동화 웹훅 보내기의 HTTP 요청 (ADR 056) 🔒
// - 공개 인터넷 https만 기본으로 허용한다. 대상에 "사설망 허용"을 켜면 집 LAN 대역(RFC 1918, CGNAT/Tailscale, IPv6 ULA)도 연다.
//   루프백/링크 로컬(클라우드 메타데이터)/compose 내부 서비스 이름은 어떤 경우에도 막는다.
// - DNS로 받은 모든 주소를 검사하고 그 주소로만 연결한다 (DNS 재바인딩 방지). 리다이렉트는 따라가지 않는다.
// - http는 연결 주소가 LAN일 때만 (공개 인터넷으로 평문 전송 금지).
// - 오류 메시지에 URL을 넣지 않는다 (Discord/Slack 웹훅 URL 자체가 비밀이다).

const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 8 * 1024;
export const MAX_BODY_BYTES = 64 * 1024;

const lan = new BlockList();
lan.addSubnet("10.0.0.0", 8, "ipv4");
lan.addSubnet("172.16.0.0", 12, "ipv4");
lan.addSubnet("192.168.0.0", 16, "ipv4");
lan.addSubnet("100.64.0.0", 10, "ipv4");
lan.addSubnet("fc00::", 7, "ipv6");

/** 집 LAN 주소인가 (루프백/링크 로컬은 아니다) */
export function isLanAddress(ip: string): boolean {
  const addr = ip.replace(/^\[|\]$/g, "").toLowerCase();
  const v = isIP(addr);
  if (v === 0) return false;
  if (v === 6) {
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(addr);
    if (mapped?.[1] !== undefined) return isLanAddress(mapped[1]);
    return lan.check(addr, "ipv6");
  }
  return lan.check(addr, "ipv4");
}

export function isAllowedAddress(ip: string, allowPrivate: boolean): boolean {
  return isPublicAddress(ip) || (allowPrivate && isLanAddress(ip));
}

export type DestinationUrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

/** 저장/전송 전 URL 검사 (호스트 이름 수준). 실제 주소는 연결할 때 다시 본다 */
export function checkDestinationUrl(
  input: string,
  opts: { allowPrivate: boolean },
): DestinationUrlCheck {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, reason: "URL 형식이 올바르지 않습니다" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return { ok: false, reason: "http/https 주소만 쓸 수 있습니다" };
  if (url.username !== "" || url.password !== "")
    return { ok: false, reason: "URL에 사용자 이름/비밀번호를 넣을 수 없습니다 (헤더를 쓰세요)" };
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const bare = host.replace(/^\[|\]$/g, "");
  const literal = isIP(bare) !== 0;
  if (
    INTERNAL_HOSTNAMES.some((h) => h === host) ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "host.docker.internal" ||
    (!literal && !host.includes("."))
  )
    return { ok: false, reason: "내부 서비스 주소로는 보낼 수 없습니다" };
  if (literal) {
    if (!isAllowedAddress(bare, opts.allowPrivate))
      return {
        ok: false,
        reason: opts.allowPrivate
          ? "루프백/링크 로컬 주소로는 보낼 수 없습니다"
          : "사설망 주소입니다. '사설망 허용'을 켜야 합니다",
      };
  } else if (!opts.allowPrivate && isPrivateHost(host))
    return { ok: false, reason: "사설망 주소입니다. '사설망 허용'을 켜야 합니다" };
  if (url.protocol === "http:" && !opts.allowPrivate)
    return { ok: false, reason: "공개 주소는 https만 쓸 수 있습니다" };
  url.hash = "";
  return { ok: true, url };
}

type Resolve = (host: string) => Promise<Array<{ address: string; family: number }>>;
const defaultResolve: Resolve = (host) => dnsLookup(host, { all: true, verbatim: true });

/** 호스트를 풀어 모든 주소가 허용될 때만 첫 주소를 돌려준다 */
export async function resolveAllowed(
  url: URL,
  allowPrivate: boolean,
  resolve: Resolve = defaultResolve,
): Promise<{ address: string; family: number }> {
  const bare = url.hostname.replace(/^\[|\]$/g, "");
  const fam = isIP(bare);
  const addrs = fam !== 0 ? [{ address: bare, family: fam }] : await resolve(bare);
  const first = addrs[0];
  if (first === undefined) throw new Error("주소를 찾을 수 없습니다");
  if (addrs.some((a) => !isAllowedAddress(a.address, allowPrivate)))
    throw new Error(
      allowPrivate
        ? "루프백/링크 로컬 주소로는 보낼 수 없습니다"
        : "사설망 주소로 풀립니다. '사설망 허용'을 켜야 합니다",
    );
  if (url.protocol === "http:" && addrs.some((a) => !isLanAddress(a.address)))
    throw new Error("공개 주소는 https만 쓸 수 있습니다");
  return first;
}

export interface PostRequest {
  url: URL;
  body: string;
  headers: Record<string, string>;
  allowPrivate: boolean;
  signal: AbortSignal;
}
export interface PostResponse {
  status: number;
  retryAfter: string | null;
  body: string;
}

/** 리다이렉트를 따라가지 않는 한 번의 POST */
export type Poster = (req: PostRequest) => Promise<PostResponse>;

export function createPinnedPoster(resolve: Resolve = defaultResolve): Poster {
  return async ({ url, body, headers, allowPrivate, signal }) => {
    const target = await resolveAllowed(url, allowPrivate, resolve);
    const lookup: LookupFunction = (_host, opts, cb) => {
      if (opts.all === true) cb(null, [target]);
      else cb(null, target.address, target.family);
    };
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const payload = Buffer.from(body, "utf8");
    return new Promise<PostResponse>((resolveRes, reject) => {
      const req = send(
        url,
        {
          method: "POST",
          signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
          lookup,
          headers: {
            ...headers,
            "content-type": "application/json; charset=utf-8",
            "content-length": String(payload.length),
            "user-agent": "DeskStation-Automation/1.0",
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            if (size >= MAX_RESPONSE_BYTES) return;
            chunks.push(c.subarray(0, MAX_RESPONSE_BYTES - size));
            size += c.length;
          });
          res.on("end", () => {
            const ra = res.headers["retry-after"];
            resolveRes({
              status: res.statusCode ?? 0,
              retryAfter: typeof ra === "string" ? ra : null,
              body: Buffer.concat(chunks).toString("utf8"),
            });
          });
          res.on("error", reject);
        },
      );
      // 요청 오류 메시지(ENOTFOUND 등)에는 호스트가 들어갈 수 있어 종류만 남긴다
      req.on("error", (err: NodeJS.ErrnoException) =>
        reject(
          new Error(
            err.name === "AbortError" || err.name === "TimeoutError"
              ? "응답 시간이 초과되었습니다"
              : `연결하지 못했습니다 (${err.code ?? "네트워크 오류"})`,
          ),
        ),
      );
      req.end(payload);
    });
  };
}
