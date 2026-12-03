import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

// SMB 전용 자격증명 (T2.35, ADR 016). 웹 로그인과 분리된 별도 계정이다.
// gateway는 samba와 공유하는 볼륨에 smbpasswd 형식 파일(NT 해시만, 평문 없음)을 쓰고,
// samba 컨테이너는 `passdb backend = smbpasswd:<파일>`로 인증한다. 계정의 유닉스 사용자는 samba 쪽 entrypoint가 만든다.

export const SMB_USERNAME_PATTERN = /^[a-z_][a-z0-9_-]{0,31}$/;
export const SMB_MIN_PASSWORD = 12;
export const SMB_MAX_PASSWORD = 128;

// ── MD4 (RFC 1320) ─────────────────────────────────────────
// NT 해시 = MD4(UTF-16LE(password)). Node의 OpenSSL 3는 MD4를 legacy provider로만 제공하므로 직접 구현한다.

function rotl(x: number, n: number): number {
  return (x << n) | (x >>> (32 - n));
}

const F = (p: number, q: number, r: number) => (p & q) | (~p & r);
const G = (p: number, q: number, r: number) => (p & q) | (p & r) | (q & r);
const H = (p: number, q: number, r: number) => p ^ q ^ r;

export function md4(input: Uint8Array): Uint8Array {
  const bitLen = input.length * 8;
  const padLen = (((input.length + 8) >> 6) + 1) << 6;
  const msg = new Uint8Array(padLen);
  msg.set(input);
  msg[input.length] = 0x80;
  const view = new DataView(msg.buffer);
  view.setUint32(padLen - 8, bitLen >>> 0, true);
  view.setUint32(padLen - 4, Math.floor(bitLen / 0x100000000), true);

  let a = 0x67452301;
  let b = 0xefcdab89;
  let c = 0x98badcfe;
  let d = 0x10325476;
  const x: number[] = Array.from({ length: 16 }, () => 0);

  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) x[i] = view.getUint32(off + i * 4, true);
    const [aa, bb, cc, dd] = [a, b, c, d];
    const r1 = (p: number, q: number, r: number, s: number, k: number, sh: number) =>
      rotl((p + F(q, r, s) + (x[k] ?? 0)) | 0, sh);
    const r2 = (p: number, q: number, r: number, s: number, k: number, sh: number) =>
      rotl((p + G(q, r, s) + (x[k] ?? 0) + 0x5a827999) | 0, sh);
    const r3 = (p: number, q: number, r: number, s: number, k: number, sh: number) =>
      rotl((p + H(q, r, s) + (x[k] ?? 0) + 0x6ed9eba1) | 0, sh);
    for (const k of [0, 4, 8, 12]) {
      a = r1(a, b, c, d, k, 3);
      d = r1(d, a, b, c, k + 1, 7);
      c = r1(c, d, a, b, k + 2, 11);
      b = r1(b, c, d, a, k + 3, 19);
    }
    for (const k of [0, 1, 2, 3]) {
      a = r2(a, b, c, d, k, 3);
      d = r2(d, a, b, c, k + 4, 5);
      c = r2(c, d, a, b, k + 8, 9);
      b = r2(b, c, d, a, k + 12, 13);
    }
    for (const k of [0, 2, 1, 3]) {
      a = r3(a, b, c, d, k, 3);
      d = r3(d, a, b, c, k + 8, 9);
      c = r3(c, d, a, b, k + 4, 11);
      b = r3(b, c, d, a, k + 12, 15);
    }
    a = (a + aa) | 0;
    b = (b + bb) | 0;
    c = (c + cc) | 0;
    d = (d + dd) | 0;
  }
  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  [a, b, c, d].forEach((v, i) => ov.setUint32(i * 4, v >>> 0, true));
  return out;
}

export function ntHash(password: string): string {
  const utf16 = Buffer.from(password, "utf16le");
  return Buffer.from(md4(utf16)).toString("hex").toUpperCase();
}

/** smbpasswd 한 줄. LM 해시는 쓰지 않는다 (X로 채움). */
export function smbpasswdLine(username: string, uid: number, password: string, now = new Date()) {
  if (!SMB_USERNAME_PATTERN.test(username)) throw new Error("SMB 사용자 이름 형식 오류");
  const lct = Math.floor(now.getTime() / 1000)
    .toString(16)
    .toUpperCase()
    .padStart(8, "0");
  return `${username}:${uid}:${"X".repeat(32)}:${ntHash(password)}:[U          ]:LCT-${lct}:`;
}

export interface SmbAccount {
  username: string;
  updatedAt: number;
}

/** 공유 볼륨의 자격증명 파일 관리 */
export class SmbCredentials {
  readonly #dir: string;
  readonly #uid: number;

  constructor(dir: string, uid: number) {
    this.#dir = dir;
    this.#uid = uid;
  }

  file(): string {
    return path.join(this.#dir, "smbpasswd");
  }

  async read(): Promise<SmbAccount | null> {
    try {
      const [text, s] = await Promise.all([readFile(this.file(), "utf8"), stat(this.file())]);
      const user =
        text
          .split("\n")
          .find((l) => l.includes(":"))
          ?.split(":")[0] ?? "";
      if (!SMB_USERNAME_PATTERN.test(user)) return null;
      return { username: user, updatedAt: Math.round(s.mtimeMs) };
    } catch {
      return null;
    }
  }

  async write(username: string, password: string): Promise<void> {
    if (password.length < SMB_MIN_PASSWORD || password.length > SMB_MAX_PASSWORD) {
      throw new Error(`비밀번호는 ${SMB_MIN_PASSWORD}~${SMB_MAX_PASSWORD}자여야 합니다`);
    }
    await mkdir(this.#dir, { recursive: true });
    const tmp = `${this.file()}.tmp`;
    await writeFile(tmp, `${smbpasswdLine(username, this.#uid, password)}\n`, { mode: 0o600 });
    await chmod(tmp, 0o600).catch(() => undefined);
    await rename(tmp, this.file());
  }

  async clear(): Promise<void> {
    await rm(this.file(), { force: true });
  }
}
