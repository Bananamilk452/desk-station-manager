import { randomBytes } from "node:crypto";
import { schema } from "@desk/db";
import { createTestDatabase, TEST_DATABASE_URL, type TestDatabase } from "@desk/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSecretBox } from "./crypto/secretbox.ts";
import { scrubString } from "./redact.ts";
import {
  createSecretStore,
  ensureSystemKeys,
  SESSION_KEY_NAME,
  VAPID_KEY_NAME,
} from "./secrets.ts";

describe.skipIf(TEST_DATABASE_URL === undefined)("secret store + system keys", () => {
  let tdb: TestDatabase;
  const masterKey = new Uint8Array(randomBytes(32));

  beforeAll(async () => {
    tdb = await createTestDatabase(TEST_DATABASE_URL ?? "");
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it("시크릿을 암호화해 저장하고 복호화해 읽는다", async () => {
    const store = createSecretStore(tdb.db, await createSecretBox(masterKey));
    await store.set("settings:demo:apiKey", "sk-plain-value");
    const rows = await tdb.db.select().from(schema.secrets);
    expect(rows.find((r) => r.key === "settings:demo:apiKey")?.ciphertext).not.toContain(
      "sk-plain-value",
    );
    expect(await store.get("settings:demo:apiKey")).toBe("sk-plain-value");
    await store.set("settings:demo:apiKey", "changed");
    expect(await store.get("settings:demo:apiKey")).toBe("changed");
    expect(await store.listKeys("settings:demo:")).toEqual(["settings:demo:apiKey"]);
    await store.delete("settings:demo:apiKey");
    expect(await store.get("settings:demo:apiKey")).toBeNull();
  });

  it("세션 키와 VAPID 키는 최초에 생성하고 이후엔 같은 값을 쓴다", async () => {
    const store = createSecretStore(tdb.db, await createSecretBox(masterKey));
    const first = await ensureSystemKeys(store);
    expect(first.created).toEqual([SESSION_KEY_NAME, VAPID_KEY_NAME]);
    expect(first.sessionKey.length).toBe(32);
    expect(first.vapid.publicKey.length).toBeGreaterThan(40);

    const second = await ensureSystemKeys(store);
    expect(second.created).toEqual([]);
    expect(second.sessionKey.equals(first.sessionKey)).toBe(true);
    expect(second.vapid).toEqual(first.vapid);

    // 키 원문은 로그 마스킹 대상에 등록된다.
    expect(scrubString(`x ${first.vapid.privateKey}`)).not.toContain(first.vapid.privateKey);
  });

  it("다른 마스터 키로는 읽을 수 없다", async () => {
    const other = createSecretStore(tdb.db, await createSecretBox(new Uint8Array(randomBytes(32))));
    await expect(other.get(SESSION_KEY_NAME)).rejects.toThrow(/복호화/);
  });
});
