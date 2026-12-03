import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REDACTED, scrubString } from "../core/redact.ts";
import type { SecretStore } from "../core/secrets.ts";
import { ensureMeiliKey, MEILI_KEY_NAME } from "./key.ts";

// Meilisearch 마스터 키 (T5.1): 최초 생성 → 암호화 저장(SecretStore) → 이후 재사용, 키 파일 0600, 로그에서 가림

function memoryStore(): SecretStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get: (k) => Promise.resolve(data.get(k) ?? null),
    set: (k, v) => {
      data.set(k, v);
      return Promise.resolve();
    },
    delete: (k) => {
      data.delete(k);
      return Promise.resolve();
    },
    listKeys: (p) => Promise.resolve([...data.keys()].filter((k) => k.startsWith(p))),
  };
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "desk-meili-key-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("ensureMeiliKey", () => {
  it("처음에는 만들어 저장하고, 다음부터는 같은 키를 쓴다", async () => {
    const store = memoryStore();
    const file = path.join(dir, "k", "master.key");
    const a = await ensureMeiliKey(store, { override: null, keyFile: file });
    expect(a.created).toBe(true);
    expect(a.key.length).toBeGreaterThanOrEqual(32);
    expect(store.data.get(MEILI_KEY_NAME)).toBe(a.key);
    const b = await ensureMeiliKey(store, { override: null, keyFile: file });
    expect(b).toEqual({ key: a.key, created: false });
    expect((await readFile(file, "utf8")).trim()).toBe(a.key);
    const mode = (await stat(file)).mode & 0o777;
    // Windows는 POSIX 권한을 흉내만 낸다
    expect(process.platform === "win32" || mode === 0o600).toBe(true);
  });

  it("환경변수 키가 있으면 그것을 쓰고 저장하지 않는다", async () => {
    const store = memoryStore();
    const r = await ensureMeiliKey(store, { override: "my-own-meili-key-123456", keyFile: null });
    expect(r).toEqual({ key: "my-own-meili-key-123456", created: false });
    expect(store.data.size).toBe(0);
  });

  it("키 원문은 로그/에러에서 가려진다", async () => {
    const { key } = await ensureMeiliKey(memoryStore(), { override: null, keyFile: null });
    expect(scrubString(`Bearer ${key}`)).toBe(`Bearer ${REDACTED}`);
  });
});
