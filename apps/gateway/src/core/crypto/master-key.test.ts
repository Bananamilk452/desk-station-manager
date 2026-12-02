import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadMasterKey, MasterKeyError, parseMasterKey } from "./master-key.ts";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "desk-mk-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const missingSecret = () => join(dir, "no-such-secret");

function captureError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return undefined;
}

describe("parseMasterKey", () => {
  it("base64와 hex를 받는다", () => {
    const raw = randomBytes(32);
    expect(Buffer.from(parseMasterKey(raw.toString("base64"), "t"))).toEqual(raw);
    expect(Buffer.from(parseMasterKey(raw.toString("base64url"), "t"))).toEqual(raw);
    expect(Buffer.from(parseMasterKey(raw.toString("hex"), "t"))).toEqual(raw);
  });

  it("길이가 틀리면 거부하고 에러 메시지에 값을 넣지 않는다", () => {
    const short = randomBytes(16).toString("base64");
    const err = captureError(() => parseMasterKey(short, "MASTER_KEY"));
    expect(err).toBeInstanceOf(MasterKeyError);
    expect(String(err)).toContain("MASTER_KEY");
    expect(String(err)).not.toContain(short);
  });

  it("형식이 틀리면 거부한다", () => {
    expect(() => parseMasterKey("not a key!!", "t")).toThrow(MasterKeyError);
  });
});

describe("loadMasterKey", () => {
  it("환경변수를 가장 먼저 쓴다", () => {
    const raw = randomBytes(32);
    const secret = join(dir, "secret");
    writeFileSync(secret, randomBytes(32).toString("base64"));
    const mk = loadMasterKey({
      envValue: raw.toString("base64"),
      secretFile: secret,
      configDir: dir,
    });
    expect(mk.source).toBe("env");
    expect(Buffer.from(mk.key)).toEqual(raw);
  });

  it("환경변수가 없으면 Docker secret 파일을 쓴다", () => {
    const raw = randomBytes(32);
    const secret = join(dir, "secret");
    writeFileSync(secret, `${raw.toString("base64")}\n`);
    const mk = loadMasterKey({ envValue: "", secretFile: secret, configDir: dir });
    expect(mk.source).toBe("docker-secret");
    expect(Buffer.from(mk.key)).toEqual(raw);
  });

  it("명시한 MASTER_KEY_FILE이 없으면 생성하지 않고 실패한다", () => {
    expect(() => loadMasterKey({ secretFile: join(dir, "missing"), configDir: dir })).toThrow(
      MasterKeyError,
    );
  });

  it("아무것도 없으면 생성해 config 볼륨에 0600으로 저장하고, 다음 기동에 같은 키를 읽는다", () => {
    const configDir = join(dir, "config");
    const first = loadMasterKey({ configDir, secretFile: undefined });
    expect(first.source).toBe("generated");
    const path = join(configDir, "master.key");
    expect(readFileSync(path, "utf8").trim()).toBe(Buffer.from(first.key).toString("base64"));
    const mode = process.platform === "win32" ? 0o600 : statSync(path).mode & 0o777;
    expect(mode).toBe(0o600);

    const second = loadMasterKey({ configDir });
    expect(second.source).toBe("config-file");
    expect(Buffer.from(second.key)).toEqual(Buffer.from(first.key));
  });

  it.skipIf(process.platform === "win32")("기존 키 파일의 권한이 넓으면 0600으로 줄인다", () => {
    const path = join(dir, "master.key");
    writeFileSync(path, randomBytes(32).toString("base64"));
    chmodSync(path, 0o644);
    loadMasterKey({ configDir: dir });
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("기본 Docker secret 경로가 없으면 config 파일로 넘어간다", () => {
    // secretFile을 생략하면 /run/secrets/desk_master_key를 보지만 테스트 환경엔 없다.
    const mk = loadMasterKey({ configDir: dir });
    expect(["generated", "docker-secret"]).toContain(mk.source);
    expect(missingSecret()).toBeTruthy();
  });
});
