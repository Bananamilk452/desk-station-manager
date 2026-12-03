import net from "node:net";
import tls from "node:tls";
import type { MailSecurity, ServerEndpoint } from "@desk/shared";
import type { FetchFn } from "./oauth.ts";

// 자격증명 계정 연결 테스트 (T3.6). 메일 라이브러리(4단계, R8)를 미리 정하지 않도록 로그인 확인까지만 직접 한다.
// 결과 메시지에는 서버 응답의 앞부분만 넣고, 보낸 자격증명은 절대 넣지 않는다.

export interface ProbeResult {
  ok: boolean;
  message: string | null;
}

const TIMEOUT_MS = 15_000;

/** 줄 단위 텍스트 프로토콜 (IMAP/SMTP) 연결 */
class LineConn {
  #socket: net.Socket;
  #buf = "";
  #lines: string[] = [];
  #waiters: Array<(line: string | null) => void> = [];
  #closed = false;

  constructor(socket: net.Socket) {
    this.#socket = socket;
    this.#attach(socket);
  }

  #attach(socket: net.Socket) {
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      this.#buf += chunk;
      let i: number;
      while ((i = this.#buf.indexOf("\n")) >= 0) {
        const line = this.#buf.slice(0, i).replace(/\r$/, "");
        this.#buf = this.#buf.slice(i + 1);
        const w = this.#waiters.shift();
        if (w === undefined) this.#lines.push(line);
        else w(line);
      }
    });
    const end = () => {
      this.#closed = true;
      for (const w of this.#waiters.splice(0)) w(null);
    };
    socket.on("close", end);
    socket.on("error", end);
  }

  readLine(): Promise<string> {
    const l = this.#lines.shift();
    if (l !== undefined) return Promise.resolve(l);
    if (this.#closed) return Promise.reject(new Error("연결이 끊겼습니다"));
    return new Promise((resolve, reject) => {
      this.#waiters.push((line) =>
        line === null ? reject(new Error("연결이 끊겼습니다")) : resolve(line),
      );
    });
  }

  write(line: string) {
    this.#socket.write(`${line}\r\n`);
  }

  /** STARTTLS 이후 TLS로 갈아탄다 */
  async upgrade(host: string): Promise<void> {
    const raw = this.#socket;
    raw.removeAllListeners("data");
    raw.removeAllListeners("close");
    raw.removeAllListeners("error");
    const secure = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const s = tls.connect({ socket: raw, servername: servername(host) }, () => resolve(s));
      s.once("error", reject);
    });
    this.#socket = secure;
    this.#buf = "";
    this.#lines = [];
    this.#attach(secure);
  }

  close() {
    this.#socket.destroy();
  }
}

function servername(host: string): string | undefined {
  return net.isIP(host.replace(/^\[|\]$/g, "")) === 0 ? host : undefined;
}

function connect(ep: ServerEndpoint): Promise<LineConn> {
  return new Promise((resolve, reject) => {
    const host = ep.host.replace(/^\[|\]$/g, "");
    const onError = (err: Error) => reject(new Error(`연결 실패: ${err.message}`));
    const socket =
      ep.security === "tls"
        ? tls.connect({ host, port: ep.port, servername: servername(host) }, () =>
            resolve(new LineConn(socket)),
          )
        : net.connect({ host, port: ep.port }, () => resolve(new LineConn(socket)));
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error("시간 초과")));
    socket.once("error", onError);
  });
}

const short = (s: string) => s.replace(/\s+/g, " ").slice(0, 160);

/** IMAP 문자열 리터럴. 따옴표/역슬래시는 이스케이프하고, 줄바꿈이 있으면 거부한다. */
export function imapQuote(value: string): string {
  if (/[\r\n\0]/.test(value)) throw new Error("자격증명에 줄바꿈 문자를 쓸 수 없습니다");
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

async function readTagged(conn: LineConn, tag: string): Promise<string> {
  for (;;) {
    const line = await conn.readLine();
    if (line.startsWith(`${tag} `)) return line.slice(tag.length + 1);
  }
}

export async function probeImap(
  ep: ServerEndpoint,
  auth: { username: string; password: string } | { username: string; accessToken: string },
): Promise<ProbeResult> {
  let conn: LineConn | null = null;
  try {
    conn = await connect(ep);
    const greeting = await conn.readLine();
    if (!/^\* (OK|PREAUTH)/i.test(greeting))
      return { ok: false, message: `인사 응답 오류: ${short(greeting)}` };
    if (ep.security === "starttls") {
      conn.write("a0 STARTTLS");
      const r = await readTagged(conn, "a0");
      if (!/^OK/i.test(r)) return { ok: false, message: `STARTTLS 실패: ${short(r)}` };
      await conn.upgrade(ep.host);
    }
    if ("password" in auth) {
      conn.write(`a1 LOGIN ${imapQuote(auth.username)} ${imapQuote(auth.password)}`);
    } else {
      conn.write(`a1 AUTHENTICATE XOAUTH2 ${xoauth2(auth.username, auth.accessToken)}`);
    }
    const r = await readTagged(conn, "a1");
    if (!/^OK/i.test(r)) return { ok: false, message: `로그인 실패: ${short(r)}` };
    conn.write("a2 LOGOUT");
    return { ok: true, message: null };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "IMAP 연결 실패" };
  } finally {
    conn?.close();
  }
}

export function xoauth2(user: string, token: string): string {
  return Buffer.from(`user=${user}\x01auth=Bearer ${token}\x01\x01`).toString("base64");
}

async function readSmtp(conn: LineConn): Promise<{ code: number; text: string }> {
  let text = "";
  for (;;) {
    const line = await conn.readLine();
    text += `${line.slice(4)} `;
    if (line.length < 4 || line[3] !== "-") return { code: Number(line.slice(0, 3)), text };
  }
}

export async function probeSmtp(
  ep: ServerEndpoint,
  auth: { username: string; password: string } | { username: string; accessToken: string },
): Promise<ProbeResult> {
  let conn: LineConn | null = null;
  try {
    conn = await connect(ep);
    const hello = await readSmtp(conn);
    if (hello.code !== 220) return { ok: false, message: `인사 응답 오류: ${short(hello.text)}` };
    conn.write("EHLO desk-station");
    let ehlo = await readSmtp(conn);
    if (ehlo.code !== 250) return { ok: false, message: `EHLO 실패: ${short(ehlo.text)}` };
    if (ep.security === "starttls") {
      conn.write("STARTTLS");
      const r = await readSmtp(conn);
      if (r.code !== 220) return { ok: false, message: `STARTTLS 실패: ${short(r.text)}` };
      await conn.upgrade(ep.host);
      conn.write("EHLO desk-station");
      ehlo = await readSmtp(conn);
      if (ehlo.code !== 250) return { ok: false, message: `EHLO 실패: ${short(ehlo.text)}` };
    }
    if ("password" in auth) {
      if (/[\0\r\n]/.test(auth.username + auth.password))
        return { ok: false, message: "자격증명에 쓸 수 없는 문자가 있습니다" };
      const plain = Buffer.from(`\0${auth.username}\0${auth.password}`).toString("base64");
      conn.write(`AUTH PLAIN ${plain}`);
    } else {
      conn.write(`AUTH XOAUTH2 ${xoauth2(auth.username, auth.accessToken)}`);
    }
    const r = await readSmtp(conn);
    if (r.code !== 235) return { ok: false, message: `로그인 실패: ${r.code} ${short(r.text)}` };
    conn.write("QUIT");
    return { ok: true, message: null };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "SMTP 연결 실패" };
  } finally {
    conn?.close();
  }
}

export function basicAuth(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
}

const PROPFIND_PRINCIPAL = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`;

/** CalDAV/CardDAV 서버에 로그인되는지 확인한다 (PROPFIND current-user-principal) */
export async function probeDav(
  fetchFn: FetchFn,
  url: string,
  username: string,
  password: string,
): Promise<ProbeResult> {
  try {
    const res = await fetchFn(url, {
      method: "PROPFIND",
      headers: {
        authorization: basicAuth(username, password),
        depth: "0",
        "content-type": "application/xml; charset=utf-8",
      },
      body: PROPFIND_PRINCIPAL,
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 207) return { ok: true, message: null };
    if (res.status === 401 || res.status === 403)
      return { ok: false, message: "로그인 실패 (사용자 이름 또는 비밀번호 확인)" };
    return { ok: false, message: `DAV 응답 ${res.status}` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? `연결 실패: ${err.message}` : "연결 실패" };
  }
}

export function mailgunApiBase(region: "us" | "eu"): string {
  return region === "eu" ? "https://api.eu.mailgun.net" : "https://api.mailgun.net";
}

export function mailgunSmtpHost(region: "us" | "eu"): string {
  return region === "eu" ? "smtp.eu.mailgun.org" : "smtp.mailgun.org";
}

export async function probeMailgunApi(
  fetchFn: FetchFn,
  region: "us" | "eu",
  domain: string,
  apiKey: string,
): Promise<ProbeResult> {
  try {
    const res = await fetchFn(
      `${mailgunApiBase(region)}/v3/domains/${encodeURIComponent(domain)}`,
      {
        headers: { authorization: basicAuth("api", apiKey), accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (res.ok) return { ok: true, message: null };
    if (res.status === 401) return { ok: false, message: "API 키가 올바르지 않습니다" };
    if (res.status === 404) return { ok: false, message: "도메인을 찾을 수 없습니다 (지역 확인)" };
    return { ok: false, message: `Mailgun 응답 ${res.status}` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? `연결 실패: ${err.message}` : "연결 실패" };
  }
}

export const DEFAULT_PORTS: Record<"imap" | "smtp", Record<MailSecurity, number>> = {
  imap: { tls: 993, starttls: 143, none: 143 },
  smtp: { tls: 465, starttls: 587, none: 25 },
};
