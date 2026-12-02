import { describe, expect, it } from "vitest";
import { securityHeaders } from "./headers.ts";
import {
  createAllowlist,
  DEFAULT_ALLOWLIST,
  normalizeIp,
  parseCidr,
  resolveClientIp,
} from "./ip.ts";
import { isOriginAllowed } from "./origin.ts";

describe("IP allowlist", () => {
  const list = createAllowlist(DEFAULT_ALLOWLIST);

  it("사설망/루프백을 허용한다", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.18.0.1",
      "192.168.0.10",
      "::1",
      "fd12::1",
      "fe80::1%eth0",
    ]) {
      expect.soft(list.allows(ip)).toBe(true);
    }
  });

  it("공인 IP와 경계 밖 주소를 막는다", () => {
    for (const ip of ["8.8.8.8", "172.32.0.1", "172.15.255.255", "2001:db8::1", "100.64.0.1"]) {
      expect.soft(list.allows(ip)).toBe(false);
    }
  });

  it("IPv4-mapped IPv6를 IPv4로 본다", () => {
    expect(list.allows("::ffff:192.168.1.1")).toBe(true);
    expect(list.allows("::ffff:8.8.8.8")).toBe(false);
  });

  it("알 수 없는 IP는 막는다", () => {
    expect(list.allows(null)).toBe(false);
    expect(list.allows("not-an-ip")).toBe(false);
  });

  it("단일 주소와 사용자 대역", () => {
    const l = createAllowlist(["203.0.113.7", "198.51.100.0/24"]);
    expect(l.allows("203.0.113.7")).toBe(true);
    expect(l.allows("203.0.113.8")).toBe(false);
    expect(l.allows("198.51.100.200")).toBe(true);
  });

  it("CIDR 형식 검증", () => {
    expect(parseCidr("10.0.0.0/8")).toEqual({ address: "10.0.0.0", prefix: 8, family: "ipv4" });
    expect(parseCidr("10.0.0.0/33")).toBeNull();
    expect(parseCidr("10.0.0/8")).toBeNull();
    expect(parseCidr("::/0")).toMatchObject({ prefix: 0, family: "ipv6" });
    expect(parseCidr("1.2.3.4/8/1")).toBeNull();
    expect(() => createAllowlist(["bad"])).toThrow(/형식 오류/);
  });

  it("normalizeIp", () => {
    expect(normalizeIp("[::1]")).toBe("::1");
    expect(normalizeIp("::FFFF:10.0.0.1")).toBe("10.0.0.1");
    expect(normalizeIp("x")).toBeNull();
  });
});

describe("클라이언트 IP", () => {
  it("프록시를 신뢰하지 않으면 X-Forwarded-For를 무시한다", () => {
    expect(resolveClientIp("192.168.0.2", "8.8.8.8", false)).toBe("192.168.0.2");
  });

  it("신뢰하면 가장 오른쪽 값을 쓴다 (클라이언트가 앞에 위조한 값 무시)", () => {
    expect(resolveClientIp("172.18.0.5", "10.0.0.1, 203.0.113.9", true)).toBe("203.0.113.9");
    expect(resolveClientIp("172.18.0.5", "garbage", true)).toBe("172.18.0.5");
  });
});

describe("Origin 검증", () => {
  const base = {
    selfOrigin: "http://localhost:8080",
    allowedOrigins: ["https://desk.example.com"],
  };

  it("안전한 메서드는 통과", () => {
    expect(
      isOriginAllowed({
        ...base,
        method: "GET",
        origin: "https://evil.com",
        secFetchSite: undefined,
      }),
    ).toBe(true);
  });

  it("자기 origin과 PUBLIC_ORIGIN을 허용", () => {
    expect(
      isOriginAllowed({
        ...base,
        method: "POST",
        origin: "http://localhost:8080",
        secFetchSite: undefined,
      }),
    ).toBe(true);
    expect(
      isOriginAllowed({
        ...base,
        method: "DELETE",
        origin: "https://desk.example.com",
        secFetchSite: undefined,
      }),
    ).toBe(true);
  });

  it("다른 origin, null origin을 거부", () => {
    expect(
      isOriginAllowed({
        ...base,
        method: "POST",
        origin: "https://evil.com",
        secFetchSite: "cross-site",
      }),
    ).toBe(false);
    expect(
      isOriginAllowed({ ...base, method: "POST", origin: "null", secFetchSite: undefined }),
    ).toBe(false);
    expect(
      isOriginAllowed({
        ...base,
        method: "POST",
        origin: "http://localhost:8081",
        secFetchSite: undefined,
      }),
    ).toBe(false);
  });

  it("Origin이 없으면 Sec-Fetch-Site=same-origin만 허용", () => {
    expect(
      isOriginAllowed({ ...base, method: "POST", origin: undefined, secFetchSite: "same-origin" }),
    ).toBe(true);
    expect(
      isOriginAllowed({ ...base, method: "POST", origin: undefined, secFetchSite: "same-site" }),
    ).toBe(false);
    expect(
      isOriginAllowed({ ...base, method: "POST", origin: undefined, secFetchSite: undefined }),
    ).toBe(false);
  });
});

describe("보안 헤더", () => {
  it("CSP와 기본 헤더, HTTPS일 때만 HSTS", () => {
    const http = securityHeaders({ https: false });
    expect(http["Content-Security-Policy"]).toContain("script-src 'self'");
    expect(http["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(http["Content-Security-Policy"]).not.toContain("unsafe-eval");
    expect(http["X-Frame-Options"]).toBe("DENY");
    expect(http["Strict-Transport-Security"]).toBeUndefined();
    expect(securityHeaders({ https: true })["Strict-Transport-Security"]).toContain("max-age=");
  });
});
