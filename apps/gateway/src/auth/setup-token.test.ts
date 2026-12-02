import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSetupTokenManager } from "./setup-token.ts";
import { webauthnOrigin, ChallengeStore, rpIdOf } from "./webauthn.ts";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "desk-st-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("설정 토큰", () => {
  it("발급한 토큰만 통과하고, 파일(0600)에도 남긴다", () => {
    const m = createSetupTokenManager({ configDir: dir });
    const token = m.issue();
    expect(token.length).toBeGreaterThanOrEqual(24);
    expect(m.issue()).toBe(token);
    expect(m.verify(token)).toBe(true);
    expect(m.verify(` ${token} `)).toBe(true);
    expect(m.verify(token.slice(0, -1))).toBe(false);
    expect(m.verify("")).toBe(false);
    expect(m.verify("x".repeat(1000))).toBe(false);
    const file = join(dir, "setup-token");
    expect(readFileSync(file, "utf8").trim()).toBe(token);
    const mode = process.platform === "win32" ? 0o600 : statSync(file).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("발급 전과 폐기 후에는 아무 값도 통과하지 않는다", () => {
    const m = createSetupTokenManager({ configDir: dir });
    expect(m.verify("anything")).toBe(false);
    const token = m.issue();
    m.revoke();
    expect(m.verify(token)).toBe(false);
    expect(m.active()).toBe(false);
    expect(existsSync(join(dir, "setup-token"))).toBe(false);
  });

  it("미리 정한 토큰(DESK_SETUP_TOKEN)을 쓸 수 있고 짧으면 거부한다", () => {
    const preset = "preset-token-0123456789-abcdef";
    expect(createSetupTokenManager({ configDir: dir, presetToken: preset }).issue()).toBe(preset);
    expect(() => createSetupTokenManager({ configDir: dir, presetToken: "short" }).issue()).toThrow(
      /24자/,
    );
  });

  it("기동마다 새 토큰을 만든다", () => {
    const a = createSetupTokenManager({ configDir: dir }).issue();
    const b = createSetupTokenManager({ configDir: dir }).issue();
    expect(a).not.toBe(b);
  });
});

describe("WebAuthn origin/RP ID", () => {
  it("공개 주소가 없으면 접속 origin", () => {
    expect(webauthnOrigin("http://localhost:5173", null)).toBe("http://localhost:5173");
  });
  it("같은 호스트면 공개 주소, localhost면 접속 origin, 그 밖에는 공개 주소", () => {
    const pub = "https://desk.example.com";
    expect(webauthnOrigin("https://desk.example.com", pub)).toBe(pub);
    expect(webauthnOrigin("http://localhost:8080", pub)).toBe("http://localhost:8080");
    expect(webauthnOrigin("http://192.168.0.5:8080", pub)).toBe(pub);
    expect(rpIdOf(pub)).toBe("desk.example.com");
  });
});

describe("ChallengeStore", () => {
  it("1회용이고 목적과 만료를 확인한다", () => {
    let now = 0;
    const s = new ChallengeStore(1000, () => now);
    const h = s.put("login", "c1", "o");
    expect(s.take(h, "register")).toBeNull();
    const h2 = s.put("login", "c2", "o");
    expect(s.take(h2, "login")?.challenge).toBe("c2");
    expect(s.take(h2, "login")).toBeNull();
    const h3 = s.put("reauth", "c3", "o");
    now = 1000;
    expect(s.take(h3, "reauth")).toBeNull();
    expect(s.take(undefined, "login")).toBeNull();
  });
});
