import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSecretBox, DecryptError } from "./secretbox.ts";

const key = () => new Uint8Array(randomBytes(32));

describe("secretbox", () => {
  it("암호화한 값을 같은 키와 AAD로 복호화한다", async () => {
    const box = await createSecretBox(key());
    const ct = box.encrypt("sk-test-값", "settings:llm:apiKey");
    expect(ct.startsWith("v1.")).toBe(true);
    expect(ct).not.toContain("sk-test");
    expect(box.decryptString(ct, "settings:llm:apiKey")).toBe("sk-test-값");
  });

  it("같은 평문도 매번 다른 암호문이 나온다 (랜덤 nonce)", async () => {
    const box = await createSecretBox(key());
    expect(box.encrypt("x", "a")).not.toBe(box.encrypt("x", "a"));
  });

  it("다른 AAD(다른 시크릿 자리)로는 복호화되지 않는다", async () => {
    const box = await createSecretBox(key());
    const ct = box.encrypt("secret", "a");
    expect(() => box.decrypt(ct, "b")).toThrow(DecryptError);
  });

  it("다른 마스터 키로는 복호화되지 않는다", async () => {
    const ct = (await createSecretBox(key())).encrypt("secret", "a");
    const other = await createSecretBox(key());
    expect(() => other.decrypt(ct, "a")).toThrow(DecryptError);
  });

  it("변조된 암호문을 거부하고 에러에 평문을 넣지 않는다", async () => {
    const box = await createSecretBox(key());
    const ct = box.encrypt("top-secret", "a");
    const raw = Buffer.from(ct.slice(3), "base64url");
    raw[raw.length - 1] = (raw[raw.length - 1] ?? 0) ^ 1;
    const tampered = `v1.${raw.toString("base64url")}`;
    let message = "";
    try {
      box.decrypt(tampered, "a");
    } catch (err) {
      message = String(err);
    }
    expect(message).toContain("DecryptError");
    expect(message).not.toContain("top-secret");
  });

  it("형식이 틀리면 거부한다", async () => {
    const box = await createSecretBox(key());
    expect(() => box.decrypt("v2.abc", "a")).toThrow(DecryptError);
    expect(() => box.decrypt("garbage", "a")).toThrow(DecryptError);
    expect(() => box.decrypt("v1.AAAA", "a")).toThrow(DecryptError);
  });

  it("32바이트가 아닌 키를 거부한다", async () => {
    await expect(createSecretBox(new Uint8Array(16))).rejects.toThrow(/길이/);
  });

  it("바이너리 평문도 다룬다", async () => {
    const box = await createSecretBox(key());
    const bin = new Uint8Array(randomBytes(64));
    expect(Buffer.from(box.decrypt(box.encrypt(bin, "k"), "k"))).toEqual(Buffer.from(bin));
  });
});
