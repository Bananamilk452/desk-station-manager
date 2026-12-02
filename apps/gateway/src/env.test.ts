import { describe, expect, it } from "vitest";
import { EnvError, loadEnv } from "./env.ts";

const base = { DATABASE_URL: "postgres://u:supersecret@db:5432/desk" };

describe("loadEnv", () => {
  it("기본값을 채운다", () => {
    const env = loadEnv(base);
    expect(env.PORT).toBe(8080);
    expect(env.HOST).toBe("0.0.0.0");
    expect(env.PUBLIC_ORIGIN).toBeUndefined();
  });

  it("PUBLIC_ORIGIN을 origin으로 정규화한다", () => {
    expect(loadEnv({ ...base, PUBLIC_ORIGIN: "https://Desk.Example.com/" }).PUBLIC_ORIGIN).toBe(
      "https://desk.example.com",
    );
  });

  it("경로가 있는 PUBLIC_ORIGIN은 거부한다", () => {
    expect(() => loadEnv({ ...base, PUBLIC_ORIGIN: "https://a.com/app" })).toThrow(EnvError);
  });

  it("빈 문자열은 미설정으로 본다", () => {
    const env = loadEnv({ ...base, PUBLIC_ORIGIN: "", TLS_CERT: "", TLS_KEY: "" });
    expect(env.PUBLIC_ORIGIN).toBeUndefined();
    expect(env.TLS_CERT).toBeUndefined();
  });

  it("TLS_CERT와 TLS_KEY는 함께 있어야 한다", () => {
    expect(() => loadEnv({ ...base, TLS_CERT: "/c.pem" })).toThrow(/TLS_CERT/);
    expect(loadEnv({ ...base, TLS_CERT: "/c.pem", TLS_KEY: "/k.pem" }).TLS_KEY).toBe("/k.pem");
  });

  it("1단계 보안 옵션을 해석한다", () => {
    const env = loadEnv({
      ...base,
      TRUST_PROXY: "true",
      IP_ALLOWLIST: "10.0.0.0/8, 203.0.113.5",
      DESK_SETUP_TOKEN: "x".repeat(30),
    });
    expect(env.TRUST_PROXY).toBe(true);
    expect(env.IP_ALLOWLIST).toEqual(["10.0.0.0/8", "203.0.113.5"]);
    expect(loadEnv(base).TRUST_PROXY).toBe(false);
    expect(loadEnv(base).IP_ALLOWLIST).toBeUndefined();
    expect(() => loadEnv({ ...base, IP_ALLOWLIST: "nope" })).toThrow(/IP_ALLOWLIST/);
    expect(() => loadEnv({ ...base, DESK_SETUP_TOKEN: "short" })).toThrow(/DESK_SETUP_TOKEN/);
  });

  it("MASTER_KEY 값은 에러 메시지에 나오지 않는다", () => {
    const message = (() => {
      try {
        loadEnv({ ...base, MASTER_KEY: "mk-secret-value", PORT: "99999" });
        return "";
      } catch (err) {
        return String(err);
      }
    })();
    expect(message).toContain("PORT");
    expect(message).not.toContain("mk-secret-value");
  });

  it("에러 메시지에 값(시크릿)을 넣지 않는다", () => {
    const message = (() => {
      try {
        loadEnv({ DATABASE_URL: "mysql://u:supersecret@db/x" });
        return "";
      } catch (err) {
        return String(err);
      }
    })();
    expect(message).toContain("DATABASE_URL");
    expect(message).not.toContain("supersecret");
  });
});
