import { Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger } from "../logger.ts";
import {
  clearRegisteredSecrets,
  REDACTED,
  redactDeep,
  registerSecretValue,
  scrubString,
} from "./redact.ts";

afterEach(() => clearRegisteredSecrets());

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      lines.push(chunk.toString());
      cb();
    },
  });
  return { logger: createLogger("info", false, stream), text: () => lines.join("") };
}

describe("redactDeep", () => {
  it("민감한 키 이름의 값을 가린다 (중첩/배열 포함)", () => {
    const out = redactDeep({
      password: "hunter2hunter2",
      nested: { apiKey: "sk-123", api_key: "sk-456", ok: "visible" },
      list: [{ accessToken: "t1" }, { refresh_token: "t2" }],
      headers: { authorization: "Bearer x", Cookie: "desk_session=abc" },
      keys: { p256dh: "BPxx", auth: "aa" },
      recoveryCodes: ["a", "b"],
    });
    expect(out).toEqual({
      password: REDACTED,
      nested: { apiKey: REDACTED, api_key: REDACTED, ok: "visible" },
      list: [{ accessToken: REDACTED }, { refresh_token: REDACTED }],
      headers: { authorization: REDACTED, Cookie: REDACTED },
      keys: { p256dh: REDACTED, auth: REDACTED },
      recoveryCodes: REDACTED,
    });
  });

  it("등록된 시크릿 원문이 문자열 안에 있으면 지운다", () => {
    registerSecretValue("SUPERSECRETVALUE123");
    expect(scrubString("failed with key SUPERSECRETVALUE123 !")).toBe(
      `failed with key ${REDACTED} !`,
    );
    const out = redactDeep({ msg: "x SUPERSECRETVALUE123", err: new Error("SUPERSECRETVALUE123") });
    expect(JSON.stringify(out)).not.toContain("SUPERSECRETVALUE123");
  });

  it("짧은 값은 등록하지 않는다 (오탐 방지)", () => {
    registerSecretValue("abc");
    expect(scrubString("abc")).toBe("abc");
  });

  it("순환 참조를 처리한다", () => {
    const a: Record<string, unknown> = { name: "a" };
    a["self"] = a;
    expect(redactDeep(a)).toEqual({ name: "a", self: "[Circular]" });
  });
});

describe("logger", () => {
  it("로그 객체와 메시지에서 시크릿을 지운다", () => {
    registerSecretValue("MASTERKEY-AAAAAAAAAAAA");
    const { logger, text } = capture();
    logger.info({ password: "pw-123456789", user: { clientSecret: "cs-1" } }, "login");
    logger.info("key is MASTERKEY-AAAAAAAAAAAA");
    logger.error({ err: new Error("boom MASTERKEY-AAAAAAAAAAAA") }, "failed");
    logger.info({ req: { headers: { cookie: "desk_session=zzz", authorization: "Bearer q" } } });
    const out = text();
    expect(out).not.toContain("pw-123456789");
    expect(out).not.toContain("cs-1");
    expect(out).not.toContain("MASTERKEY-AAAAAAAAAAAA");
    expect(out).not.toContain("desk_session=zzz");
    expect(out).not.toContain("Bearer q");
    expect(out).toContain(REDACTED);
    expect(out).toContain("login");
  });
});
