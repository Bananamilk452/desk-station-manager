import { describe, expect, it } from "vitest";
import { generateAppPassword, normalizeAppPassword } from "./passwords.ts";
import { parseBasicAuth, upstreamPath } from "./proxy.ts";

// 🔒 DAV 프록시 경로/인증 파싱 (T3.11, T3.12)

describe("upstreamPath", () => {
  it("/dav 접두사를 떼고 /desk/ 아래만 허용한다", () => {
    expect(upstreamPath("/dav")).toBe("/");
    expect(upstreamPath("/dav/")).toBe("/");
    expect(upstreamPath("/dav/desk/")).toBe("/desk/");
    expect(upstreamPath("/dav/desk/calendar/a.ics")).toBe("/desk/calendar/a.ics");
    expect(upstreamPath("/dav/desk")).toBe("/desk");
  });

  it("다른 사용자/경로 탈출/인코딩 우회는 거부한다", () => {
    expect(upstreamPath("/dav/other/calendar/")).toBeNull();
    expect(upstreamPath("/dav/desk/../other/")).toBeNull();
    expect(upstreamPath("/dav/desk/%2e%2e/other/")).toBeNull();
    expect(upstreamPath("/dav/desk%2fother/")).toBeNull();
    expect(upstreamPath("/dav/desk/a%5cb")).toBeNull();
    expect(upstreamPath("/dav/desk/%00")).toBeNull();
    expect(upstreamPath("/dav/desk/%E0%A4%A")).toBeNull();
    expect(upstreamPath("/davx/desk/")).toBeNull();
    expect(upstreamPath("/api/x")).toBeNull();
  });
});

function b64(s: string) {
  return Buffer.from(s).toString("base64");
}

describe("parseBasicAuth", () => {
  it("사용자:비밀번호 (비밀번호에 콜론 허용)", () => {
    expect(parseBasicAuth(`Basic ${b64("desk:ab:cd")}`)).toEqual({ user: "desk", pass: "ab:cd" });
  });
  it("형식이 틀리면 null", () => {
    expect(parseBasicAuth(undefined)).toBeNull();
    expect(parseBasicAuth("Bearer x")).toBeNull();
    expect(parseBasicAuth(`Basic ${b64("nocolon")}`)).toBeNull();
  });
});

describe("앱 비밀번호", () => {
  it("xxxxx-xxxxx-xxxxx-xxxxx, 혼동 문자 없음, 매번 다름", () => {
    const a = generateAppPassword();
    expect(a).toMatch(/^[a-z2-9]{5}(-[a-z2-9]{5}){3}$/);
    expect(a).not.toMatch(/[01ilo]/);
    expect(generateAppPassword()).not.toBe(a);
  });
  it("정규화: 대소문자/공백/하이픈 무시", () => {
    expect(normalizeAppPassword("ABCDE-fghjk mnpqr-stuvw")).toBe("abcdefghjkmnpqrstuvw");
  });
});
