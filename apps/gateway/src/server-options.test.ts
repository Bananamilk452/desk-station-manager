import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tlsServerOptions } from "./server-options.ts";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "desk-tls-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("gateway 자체 TLS (T1.28)", () => {
  it("TLS_CERT/TLS_KEY가 없으면 HTTP", () => {
    expect(tlsServerOptions({ TLS_CERT: undefined, TLS_KEY: undefined })).toBeNull();
  });

  it("둘 다 있으면 HTTPS 서버 옵션을 만든다", () => {
    const cert = join(dir, "c.pem");
    const key = join(dir, "k.pem");
    writeFileSync(cert, "CERT");
    writeFileSync(key, "PRIVATE KEY CONTENT");
    const opts = tlsServerOptions({ TLS_CERT: cert, TLS_KEY: key });
    expect(opts?.serverOptions.cert.toString()).toBe("CERT");
    expect(typeof opts?.createServer).toBe("function");
  });

  it("파일이 없으면 경로만 담아 실패한다", () => {
    expect(() =>
      tlsServerOptions({ TLS_CERT: join(dir, "nope.pem"), TLS_KEY: join(dir, "k.pem") }),
    ).toThrow(/TLS_CERT.*nope\.pem/);
  });
});
