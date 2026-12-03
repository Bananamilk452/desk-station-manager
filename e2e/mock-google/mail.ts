import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import net from "node:net";

// 가짜 Gmail API(sendAs.list, messages.send)와 Mailgun API (4단계 E2E, ADR 025).
// Gmail 문서의 동작을 흉내 낸다: From이 확인된(accepted) 별칭이고 smtpMsa가 있으면 그 SMTP(여기서는 "Mailgun")로
// 릴레이하고, 보낸 메일을 SENT(IMAP "Sent")에 남긴다. 등록되지 않았거나 확인 대기 중인 From은 기본 주소로 바꾼다.
// 실제 배달과 보관은 GreenMail(테스트용 IMAP/SMTP)에 한다.

const MAIL_HOST = process.env["GREENMAIL_HOST"] ?? "greenmail";
const SMTP_PORT = Number(process.env["GREENMAIL_SMTP_PORT"] ?? 3025);
const IMAP_PORT = Number(process.env["GREENMAIL_IMAP_PORT"] ?? 3143);
export const ALIAS = "me@mydomain.test";

interface SentEntry {
  id: string;
  at: string;
  from: string;
  originalFrom: string;
  to: string[];
  subject: string;
  route: string;
}
const gmailSent: SentEntry[] = [];
const mailgunSent: SentEntry[] = [];

// ── 아주 작은 줄 단위 클라이언트 (SMTP/IMAP) ──

class Lines {
  #buf = "";
  #waiters: Array<(l: string) => void> = [];
  #lines: string[] = [];
  readonly socket: net.Socket;
  constructor(socket: net.Socket) {
    this.socket = socket;
    socket.setEncoding("utf8");
    socket.on("data", (c: string) => {
      this.#buf += c;
      let i: number;
      while ((i = this.#buf.indexOf("\n")) >= 0) {
        const line = this.#buf.slice(0, i).replace(/\r$/, "");
        this.#buf = this.#buf.slice(i + 1);
        const w = this.#waiters.shift();
        if (w === undefined) this.#lines.push(line);
        else w(line);
      }
    });
  }
  read(): Promise<string> {
    const l = this.#lines.shift();
    if (l !== undefined) return Promise.resolve(l);
    return new Promise((resolve) => this.#waiters.push(resolve));
  }
  write(s: string) {
    this.socket.write(s);
  }
}

function connect(port: number): Promise<Lines> {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, MAIL_HOST, () => resolve(new Lines(s)));
    s.setTimeout(15_000, () => s.destroy(new Error("timeout")));
    s.once("error", reject);
  });
}

async function smtpReply(c: Lines): Promise<number> {
  for (;;) {
    const l = await c.read();
    if (l.length < 4 || l[3] !== "-") return Number(l.slice(0, 3));
  }
}

export async function smtpDeliver(from: string, rcpts: string[], data: Buffer): Promise<void> {
  const c = await connect(SMTP_PORT);
  try {
    if ((await smtpReply(c)) !== 220) throw new Error("smtp greeting");
    c.write("EHLO mock-relay\r\n");
    await smtpReply(c);
    c.write(`MAIL FROM:<${from}>\r\n`);
    if ((await smtpReply(c)) !== 250) throw new Error("MAIL FROM");
    for (const r of rcpts) {
      c.write(`RCPT TO:<${r}>\r\n`);
      if ((await smtpReply(c)) !== 250) throw new Error("RCPT TO");
    }
    c.write("DATA\r\n");
    if ((await smtpReply(c)) !== 354) throw new Error("DATA");
    const body = data.toString("utf8").replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
    c.write(`${body}${body.endsWith("\r\n") ? "" : "\r\n"}.\r\n`);
    if ((await smtpReply(c)) !== 250) throw new Error("message rejected");
    c.write("QUIT\r\n");
  } finally {
    c.socket.destroy();
  }
}

async function imapTagged(c: Lines, tag: string): Promise<string> {
  for (;;) {
    const l = await c.read();
    if (l.startsWith(`${tag} `)) return l.slice(tag.length + 1);
  }
}

/** 메일함에 메시지를 넣는다 (없으면 만든다). GreenMail은 인증을 끈 상태라 아무 비밀번호나 된다. */
export async function imapAppend(
  user: string,
  folder: string,
  raw: Buffer,
  flags: string[] = [],
): Promise<void> {
  const c = await connect(IMAP_PORT);
  try {
    await c.read();
    c.write(`a1 LOGIN "${user}" "x"\r\n`);
    if (!(await imapTagged(c, "a1")).startsWith("OK")) throw new Error("login");
    if (folder !== "INBOX") {
      c.write(`a2 CREATE "${folder}"\r\n`);
      await imapTagged(c, "a2");
    }
    const data = Buffer.from(raw.toString("utf8").replace(/\r?\n/g, "\r\n"));
    c.write(`a3 APPEND "${folder}" (${flags.join(" ")}) {${data.length}}\r\n`);
    const cont = await c.read();
    if (!cont.startsWith("+")) throw new Error(`append: ${cont}`);
    c.socket.write(data);
    c.write("\r\n");
    if (!(await imapTagged(c, "a3")).startsWith("OK")) throw new Error("append rejected");
    c.write("a4 LOGOUT\r\n");
  } finally {
    c.socket.destroy();
  }
}

export async function imapCreate(user: string, folders: string[]): Promise<void> {
  const c = await connect(IMAP_PORT);
  try {
    await c.read();
    c.write(`a1 LOGIN "${user}" "x"\r\n`);
    await imapTagged(c, "a1");
    let n = 2;
    for (const f of folders) {
      c.write(`a${n} CREATE "${f}"\r\n`);
      await imapTagged(c, `a${n}`);
      n++;
    }
    c.write(`a${n} LOGOUT\r\n`);
  } finally {
    c.socket.destroy();
  }
}

// ── MIME 헤더 ──

function headerBlock(raw: string): { head: string; body: string } {
  const i = raw.search(/\r?\n\r?\n/);
  return i < 0 ? { head: raw, body: "" } : { head: raw.slice(0, i), body: raw.slice(i) };
}

function headerValue(head: string, name: string): string {
  const unfolded = head.replace(/\r?\n[ \t]+/g, " ");
  const m = new RegExp(`^${name}:\\s*(.*)$`, "im").exec(unfolded);
  return m?.[1]?.trim() ?? "";
}

function addresses(v: string): string[] {
  const out: string[] = [];
  for (const m of v.matchAll(/<([^<>\s]+@[^<>\s]+)>|([^\s,<>"]+@[^\s,<>";]+)/g)) {
    const a = (m[1] ?? m[2] ?? "").toLowerCase();
    if (a !== "" && !out.includes(a)) out.push(a);
  }
  return out;
}

/** RFC 2047 encoded-word. 이어진 단어는 바이트를 합친 뒤 한 번에 푼다 (UTF-8 글자가 단어 사이에서 잘린다) */
function decodeWords(s: string): string {
  const joined = s.replace(/\?=\s+=\?/g, "?==?");
  return joined.replace(/(?:=\?[^?]+\?[BbQq]\?[^?]*\?=)+/g, (run) => {
    const bytes: Buffer[] = [];
    for (const m of run.matchAll(/=\?[^?]+\?([BbQq])\?([^?]*)\?=/g)) {
      const enc = (m[1] ?? "B").toUpperCase();
      const text = m[2] ?? "";
      if (enc === "B") bytes.push(Buffer.from(text, "base64"));
      else
        bytes.push(
          Buffer.from(
            text
              .replace(/_/g, " ")
              .replace(/=([0-9A-Fa-f]{2})/g, (_x, h: string) =>
                String.fromCharCode(Number.parseInt(h, 16)),
              ),
            "latin1",
          ),
        );
    }
    return Buffer.concat(bytes).toString("utf8");
  });
}

function stripHeader(head: string, name: string): string {
  return head.replace(new RegExp(`^${name}:.*(?:\\r?\\n[ \\t].*)*\\r?\\n?`, "gim"), "");
}

const esc = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

async function bodyOf(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
  return Buffer.concat(chunks);
}

function send(res: ServerResponse, status: number, body: unknown) {
  const html = typeof body === "string";
  res.writeHead(status, { "content-type": html ? "text/html; charset=utf-8" : "application/json" });
  res.end(html ? body : JSON.stringify(body));
}

/** 처리했으면 true */
export async function handleMail(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: {
    authorized: (req: IncomingMessage) => boolean;
    email: string;
    page: (title: string, inner: string) => string;
  },
): Promise<boolean> {
  const path = url.pathname;
  const method = req.method ?? "GET";

  if (path.startsWith("/gmail/v1/")) {
    if (!ctx.authorized(req)) {
      send(res, 401, {
        error: { code: 401, message: "Request had invalid authentication credentials." },
      });
      return true;
    }
    if (path === "/gmail/v1/users/me/settings/sendAs" && method === "GET") {
      send(res, 200, {
        sendAs: [
          {
            sendAsEmail: ctx.email,
            displayName: "Owner",
            isPrimary: true,
            isDefault: true,
            treatAsAlias: false,
          },
          {
            sendAsEmail: ALIAS,
            displayName: "Desk 별칭",
            signature: "<p>— 나의 도메인에서</p>",
            isPrimary: false,
            isDefault: false,
            treatAsAlias: false,
            verificationStatus: "accepted",
            smtpMsa: { host: "smtp.mailgun.org", port: 587, securityMode: "starttls" },
          },
          { sendAsEmail: "pending@mydomain.test", displayName: "", verificationStatus: "pending" },
        ],
      });
      return true;
    }
    if (path === "/gmail/v1/users/me/messages/send" && method === "POST") {
      const json: unknown = JSON.parse((await bodyOf(req)).toString("utf8"));
      const rawB64 =
        typeof json === "object" && json !== null && "raw" in json && typeof json.raw === "string"
          ? json.raw
          : "";
      const raw = Buffer.from(rawB64, "base64url").toString("utf8");
      const { head, body } = headerBlock(raw);
      const from = addresses(headerValue(head, "From"))[0] ?? ctx.email;
      const rcpts = [
        ...addresses(headerValue(head, "To")),
        ...addresses(headerValue(head, "Cc")),
        ...addresses(headerValue(head, "Bcc")),
      ];
      if (rcpts.length === 0) {
        send(res, 400, { error: { code: 400, message: "Recipient address required" } });
        return true;
      }
      let route: string;
      let outHead = head;
      if (from === ALIAS) route = "별칭 smtpMsa → smtp.mailgun.org (Mailgun 릴레이)";
      else if (from === ctx.email) route = "Gmail 서버 직접";
      else {
        route = "Gmail 서버 직접 (등록/확인되지 않은 From → 기본 주소로 바꿈)";
        outHead = outHead.replace(/^From:.*$/im, `From: ${ctx.email}`);
      }
      const delivered = Buffer.from(`${stripHeader(outHead, "Bcc")}${body}`);
      await smtpDeliver(from === ALIAS ? ALIAS : ctx.email, rcpts, delivered);
      await imapAppend(ctx.email, "Sent", Buffer.from(`${outHead}${body}`), ["\\Seen"]);
      const id = randomBytes(8).toString("hex");
      gmailSent.push({
        id,
        at: new Date().toISOString(),
        from: addresses(headerValue(outHead, "From"))[0] ?? "",
        originalFrom: from,
        to: rcpts,
        subject: decodeWords(headerValue(head, "Subject")),
        route,
      });
      send(res, 200, { id, threadId: id, labelIds: ["SENT"] });
      return true;
    }
  }

  // Mailgun (방식 B/C 대비책)
  const mg = /^\/mailgun\/v3\/([^/]+)\/messages\.mime$/.exec(path);
  if (mg !== null && method === "POST") {
    const ct = req.headers["content-type"] ?? "";
    const boundary = /boundary=("?)([^";]+)\1/.exec(ct)?.[2] ?? "";
    const text = (await bodyOf(req)).toString("utf8");
    const parts = text.split(`--${boundary}`);
    let to: string[] = [];
    let message = "";
    for (const p of parts) {
      const { head, body } = headerBlock(p.replace(/^\r?\n/, ""));
      const name = /name="([^"]+)"/.exec(head)?.[1];
      const value = body.replace(/^\r?\n\r?\n/, "").replace(/\r?\n$/, "");
      if (name === "to") to = addresses(value);
      if (name === "message") message = value;
    }
    const { head } = headerBlock(message);
    const from = addresses(headerValue(head, "From"))[0] ?? "";
    await smtpDeliver(from, to, Buffer.from(message));
    mailgunSent.push({
      id: randomBytes(6).toString("hex"),
      at: new Date().toISOString(),
      from,
      originalFrom: from,
      to,
      subject: decodeWords(headerValue(head, "Subject")),
      route: `Mailgun API (${decodeURIComponent(mg[1] ?? "")})`,
    });
    send(res, 200, {
      id: `<${randomBytes(6).toString("hex")}@mailgun.mock>`,
      message: "Queued. Thank you.",
    });
    return true;
  }
  if (/^\/mailgun\/v3\/domains\/[^/]+$/.test(path)) {
    send(res, 200, { domain: { state: "active" } });
    return true;
  }

  // ── 테스트 제어 / 확인 화면 ──
  if (path === "/__test/mail/seed" && method === "POST") {
    const b: unknown = JSON.parse((await bodyOf(req)).toString("utf8"));
    if (typeof b !== "object" || b === null || !("user" in b) || !("raw" in b)) {
      send(res, 400, { error: "user/raw required" });
      return true;
    }
    const folder = "folder" in b && typeof b.folder === "string" ? b.folder : "INBOX";
    const flags =
      "flags" in b && Array.isArray(b.flags)
        ? b.flags.filter((f): f is string => typeof f === "string")
        : [];
    await imapAppend(String(b.user), folder, Buffer.from(String(b.raw)), flags);
    send(res, 200, { ok: true });
    return true;
  }
  if (path === "/__test/mail/folders" && method === "POST") {
    const b: unknown = JSON.parse((await bodyOf(req)).toString("utf8"));
    if (
      typeof b === "object" &&
      b !== null &&
      "user" in b &&
      "folders" in b &&
      Array.isArray(b.folders)
    )
      await imapCreate(String(b.user), b.folders.map(String));
    send(res, 200, { ok: true });
    return true;
  }
  if (path === "/__test/mail/deliver" && method === "POST") {
    const b: unknown = JSON.parse((await bodyOf(req)).toString("utf8"));
    if (typeof b === "object" && b !== null && "from" in b && "to" in b && "raw" in b) {
      await smtpDeliver(String(b.from), [String(b.to)], Buffer.from(String(b.raw)));
      send(res, 200, { ok: true });
    } else send(res, 400, { error: "from/to/raw required" });
    return true;
  }
  if (path === "/__test/gmail/sent") {
    send(res, 200, { items: gmailSent, mailgun: mailgunSent });
    return true;
  }
  if (path === "/__view/gmail") {
    const rows = [...gmailSent, ...mailgunSent]
      .map(
        (e) =>
          `<tr><td>${esc(e.subject)}</td><td>${esc(e.from)}</td><td>${esc(e.to.join(", "))}</td><td>${esc(e.route)}</td></tr>`,
      )
      .join("");
    send(
      res,
      200,
      ctx.page(
        "Gmail 보낸편지함",
        `<h1>Gmail 보낸편지함 — ${esc(ctx.email)}</h1><p class=muted>messages.send로 보낸 메일과 실제 발송 경로 (sendAs.smtpMsa)</p><table><tr><th>제목</th><th>From</th><th>받는 사람</th><th>경로</th></tr>${rows}</table>`,
      ),
    );
    return true;
  }
  return false;
}
