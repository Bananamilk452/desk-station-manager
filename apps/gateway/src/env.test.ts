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
