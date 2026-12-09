import { describe, expect, it } from "vitest";
import { checkDestinationUrl, isAllowedAddress, isLanAddress, resolveAllowed } from "./outbound.ts";

// 🔒 웹훅 보내기 SSRF 방지 (ADR 056)

describe("checkDestinationUrl", () => {
  const pub = { allowPrivate: false };
  const lan = { allowPrivate: true };

  it("공개 https는 통과, URL 조각은 지운다", () => {
    const r = checkDestinationUrl("https://discord.com/api/webhooks/1/abc#x", pub);
    expect(r.ok && r.url.href).toBe("https://discord.com/api/webhooks/1/abc");
  });

  it("공개 주소의 http, 사용자 정보, 다른 프로토콜은 거부", () => {
    expect(checkDestinationUrl("http://example.com/hook", pub).ok).toBe(false);
    expect(checkDestinationUrl("https://u:p@example.com/hook", pub).ok).toBe(false);
    expect(checkDestinationUrl("ftp://example.com/x", pub).ok).toBe(false);
    expect(checkDestinationUrl("file:///etc/passwd", lan).ok).toBe(false);
    expect(checkDestinationUrl("not a url", pub).ok).toBe(false);
  });

  it("compose 내부 서비스/점 없는 이름/localhost는 사설망 허용이어도 거부", () => {
    const urls = [
      "http://postgres:5432/",
      "http://gateway:8080/api",
      "http://hindsight/",
      "http://myservice/",
      "http://localhost:8123/",
      "http://foo.localhost/",
      "http://host.docker.internal/",
    ];
    expect(urls.filter((u) => checkDestinationUrl(u, lan).ok)).toEqual([]);
  });

  it("사설 IP/이름은 사설망 허용일 때만", () => {
    const urls = [
      "http://192.168.0.10:8123/api/webhook/x",
      "http://10.0.0.5/",
      "http://172.20.1.1/",
      "http://100.100.1.1/",
      "http://homeassistant.local:8123/",
      "http://n8n.lan/webhook",
      "http://[fd00::1]/",
    ];
    expect(urls.filter((u) => checkDestinationUrl(u, pub).ok)).toEqual([]);
    expect(urls.filter((u) => !checkDestinationUrl(u, lan).ok)).toEqual([]);
  });

  it("루프백/링크 로컬(메타데이터)/0.0.0.0은 항상 거부", () => {
    const urls = [
      "http://127.0.0.1/",
      "http://169.254.169.254/latest/meta-data",
      "http://0.0.0.0/",
      "http://[::1]/",
      "http://[fe80::1]/",
      "http://[::ffff:127.0.0.1]/",
    ];
    expect(urls.filter((u) => checkDestinationUrl(u, lan).ok)).toEqual([]);
  });
});

describe("주소 판단", () => {
  it("LAN 대역", () => {
    expect(isLanAddress("192.168.1.2")).toBe(true);
    expect(isLanAddress("::ffff:10.1.2.3")).toBe(true);
    expect(isLanAddress("fd12::1")).toBe(true);
    expect(isLanAddress("127.0.0.1")).toBe(false);
    expect(isLanAddress("169.254.1.1")).toBe(false);
    expect(isLanAddress("8.8.8.8")).toBe(false);
  });
  it("허용 판단", () => {
    expect(isAllowedAddress("8.8.8.8", false)).toBe(true);
    expect(isAllowedAddress("192.168.1.2", false)).toBe(false);
    expect(isAllowedAddress("192.168.1.2", true)).toBe(true);
    expect(isAllowedAddress("127.0.0.1", true)).toBe(false);
  });
});

const fixed =
  (...ips: string[]) =>
  () =>
    Promise.resolve(ips.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));

describe("resolveAllowed (DNS 결과 검사)", () => {
  it("공개 이름이 사설 주소로 풀리면 거부 (DNS 재바인딩)", async () => {
    const url = new URL("https://evil.example.com/");
    await expect(resolveAllowed(url, false, fixed("10.0.0.1"))).rejects.toThrow(/사설망/);
    await expect(resolveAllowed(url, false, fixed("93.184.216.34", "127.0.0.1"))).rejects.toThrow(
      /사설망/,
    );
    await expect(resolveAllowed(url, false, fixed("93.184.216.34"))).resolves.toMatchObject({
      address: "93.184.216.34",
    });
  });

  it("사설망 허용이어도 루프백/메타데이터로 풀리면 거부", async () => {
    const url = new URL("http://ha.example.com/");
    await expect(resolveAllowed(url, true, fixed("127.0.0.1"))).rejects.toThrow(/루프백/);
    await expect(resolveAllowed(url, true, fixed("169.254.169.254"))).rejects.toThrow(/루프백/);
    await expect(resolveAllowed(url, true, fixed("192.168.1.5"))).resolves.toMatchObject({
      address: "192.168.1.5",
    });
  });

  it("http는 LAN 주소로 풀릴 때만", async () => {
    const url = new URL("http://ha.example.com/");
    await expect(resolveAllowed(url, true, fixed("93.184.216.34"))).rejects.toThrow(/https/);
  });

  it("오류 메시지에 URL을 넣지 않는다", async () => {
    const url = new URL("https://discord.com/api/webhooks/123/SECRET_TOKEN_VALUE");
    await expect(resolveAllowed(url, false, fixed("10.0.0.1"))).rejects.not.toThrow(
      /SECRET_TOKEN_VALUE|discord/,
    );
  });
});
