import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { md4, ntHash, SmbCredentials, smbpasswdLine } from "./smb.ts";

// T2.35 🔒 SMB 자격증명: NT 해시와 smbpasswd 형식

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

describe("md4 (RFC 1320 부록 A.5 테스트 벡터)", () => {
  it.each([
    ["", "31d6cfe0d16ae931b73c59d7e0c089c0"],
    ["a", "bde52cb31de33e46245e05fbdbd6fb24"],
    ["abc", "a448017aaf21d8525fc10ae87aa6729d"],
    ["message digest", "d9130a8164549fe818874806e1c7014b"],
    ["abcdefghijklmnopqrstuvwxyz", "d79e1c308aa5bbcdeea8ed63df412da9"],
    [
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
      "043f8582f241db351ce627e153e7f0e4",
    ],
    [
      "12345678901234567890123456789012345678901234567890123456789012345678901234567890",
      "e33b4ddc9c38f2199c3e7b164fcc0536",
    ],
  ])("%j", (input, expected) => {
    expect(hex(md4(new TextEncoder().encode(input)))).toBe(expected);
  });
});

describe("ntHash", () => {
  it("알려진 NT 해시와 같다", () => {
    expect(ntHash("password")).toBe("8846F7EAEE8FB117AD06BDD830B7586C");
    expect(ntHash("")).toBe("31D6CFE0D16AE931B73C59D7E0C089C0");
  });
});

describe("smbpasswdLine", () => {
  it("평문 없이 NT 해시만 쓴다", () => {
    const line = smbpasswdLine("desk", 1000, "correct horse battery", new Date(0x65000000 * 1000));
    expect(line).toBe(
      `desk:1000:${"X".repeat(32)}:${ntHash("correct horse battery")}:[U          ]:LCT-65000000:`,
    );
    expect(line).not.toContain("correct horse");
  });

  it.each(["Desk", "1abc", "a b", "a:b", "a\nb", "", "x".repeat(33)])(
    "사용자 이름 형식 오류: %j",
    (name) => {
      expect(() => smbpasswdLine(name, 1000, "x".repeat(12))).toThrow(/사용자 이름/);
    },
  );
});

describe("SmbCredentials", () => {
  it("쓰고 읽고 지운다. 짧은 비밀번호는 거부한다", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "desk-smb-"));
    try {
      const creds = new SmbCredentials(path.join(dir, "samba"), 1000);
      expect(await creds.read()).toBeNull();
      await expect(creds.write("desk", "short")).rejects.toThrow(/비밀번호/);
      await creds.write("desk", "a-long-smb-password");
      const acct = await creds.read();
      expect(acct?.username).toBe("desk");
      const text = await readFile(creds.file(), "utf8");
      expect(text).not.toContain("a-long-smb-password");
      expect(text).toContain(ntHash("a-long-smb-password"));
      await creds.clear();
      expect(await creds.read()).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
