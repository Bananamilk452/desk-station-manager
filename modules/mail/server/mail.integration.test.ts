import { randomBytes, randomUUID } from "node:crypto";
import { createFakeCtx, type FakeCtx } from "@desk/module-files/test-ctx";
import {
  createTestDatabase,
  moduleDb,
  TEST_DATABASE_URL,
  type TestDatabase,
} from "@desk/db/testing";
import { DEFAULT_MAIL_ENDPOINTS, type ModuleContext } from "@desk/module-sdk/server";
import type { AccountInfo } from "@desk/shared";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import MailComposer from "nodemailer/lib/mail-composer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DraftService } from "./drafts.ts";
import { IdentityService } from "./identities.ts";
import { mailConnector } from "./search.ts";
import { MailService } from "./service.ts";

// 메일 동기화/상태 변경/발송 통합 테스트 (T4.2~T4.20, ADR 023, 025).
// 실제 IMAP/SMTP 서버(GreenMail, 인증 끔)와 Postgres가 있을 때만 돈다:
//   docker run -d -p 3143:3143 -p 3025:3025 greenmail/standalone:2.1.16
//   TEST_IMAP_HOST=localhost TEST_DATABASE_URL=postgres://... pnpm test

const HOST = process.env["TEST_IMAP_HOST"];
const IMAP_PORT = Number(process.env["TEST_IMAP_PORT"] ?? 3143);
const SMTP_PORT = Number(process.env["TEST_SMTP_PORT"] ?? 3025);
const enabled = HOST !== undefined && TEST_DATABASE_URL !== undefined;

const run = randomBytes(4).toString("hex");
const aliceUser = `alice-${run}@example.test`;
const gmailUser = `owner-${run}@gmail.test`;
const imapEp = { host: HOST ?? "localhost", port: IMAP_PORT, security: "none" as const };
const smtpEp = { host: HOST ?? "localhost", port: SMTP_PORT, security: "none" as const };
const now = new Date().toISOString();

const alice: AccountInfo = {
  id: randomUUID(),
  kind: "imap",
  label: "Alice IMAP",
  identity: aliceUser,
  services: ["mail", "send"],
  status: "ok",
  lastError: null,
  config: { username: aliceUser, imap: imapEp, smtp: smtpEp },
  createdAt: now,
  updatedAt: now,
};
const gmail: AccountInfo = {
  id: randomUUID(),
  kind: "google",
  label: "Gmail",
  identity: gmailUser,
  services: ["mail", "send"],
  status: "ok",
  lastError: null,
  config: { email: gmailUser },
  createdAt: now,
  updatedAt: now,
};
const accounts = [alice, gmail];

function ext(user: string): ImapFlow {
  const c = new ImapFlow({
    host: imapEp.host,
    port: IMAP_PORT,
    secure: false,
    doSTARTTLS: false,
    auth: { user, pass: "pw" },
    logger: false,
  });
  c.on("error", () => {});
  return c;
}

async function withExt<T>(user: string, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const c = ext(user);
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.logout().catch(() => c.close());
  }
}

async function raw(o: {
  from: string;
  to: string;
  subject: string;
  date: Date;
  html?: string;
  text?: string;
  attach?: boolean;
  messageId?: string;
}): Promise<Buffer> {
  return new MailComposer({
    from: o.from,
    to: o.to,
    subject: o.subject,
    date: o.date,
    ...(o.html === undefined ? {} : { html: o.html }),
    text: o.text ?? "본문",
    messageId: o.messageId ?? `<${randomUUID()}@example.test>`,
    ...(o.attach === true
      ? { attachments: [{ filename: "보고서.txt", content: Buffer.from("첨부 내용") }] }
      : {}),
  })
    .compile()
    .build();
}

const fetches: Array<{ url: string; init?: RequestInit | undefined }> = [];
async function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  fetches.push({ url, init });
  if (url.endsWith("/gmail/v1/users/me/settings/sendAs"))
    return Response.json({
      sendAs: [
        { sendAsEmail: gmailUser, isPrimary: true, isDefault: true, displayName: "Owner" },
        {
          sendAsEmail: `me-${run}@mydomain.test`,
          displayName: "Me (Mailgun)",
          verificationStatus: "accepted",
          signature: '<b>서명</b><img src=x onerror="alert(1)">',
          smtpMsa: { host: "smtp.mailgun.org" },
        },
        { sendAsEmail: "pending@mydomain.test", verificationStatus: "pending" },
      ],
    });
  if (url.endsWith("/gmail/v1/users/me/messages/send"))
    return Response.json({ id: "gmail-msg-1", threadId: "t1", labelIds: ["SENT"] });
  if (url.includes("/messages.mime")) return Response.json({ id: "<mg-1@mg>", message: "Queued" });
  return new Response("not found", { status: 404 });
}

let db: TestDatabase;
let ctx: FakeCtx;
let svc: MailService;
let ids: IdentityService;
let drafts: DraftService;
const notified: Array<{ category: string; title: string; link?: string | undefined }> = [];
const reauth: string[] = [];

function makeCtx(): Partial<ModuleContext> {
  return {
    db: moduleDb(db.db),
    notify: (n) => {
      notified.push({ category: n.category, title: n.title, link: n.link });
      return Promise.resolve();
    },
    accounts: {
      list: () => Promise.resolve(accounts),
      get: (id) => Promise.resolve(accounts.find((a) => a.id === id) ?? null),
      getAccessToken: () => Promise.resolve("mock-access-token"),
      getCredentials: (id) =>
        Promise.resolve(
          id === alice.id
            ? { kind: "imap", username: aliceUser, password: "pw", smtpPassword: "pw" }
            : null,
        ),
      reportAuthFailure: (id) => {
        reauth.push(id);
        return Promise.resolve();
      },
      endpoints: () => ({
        googleApi: "https://gmail.mock",
        googlePeopleApi: "https://people.mock",
        microsoftGraph: "https://graph.mock",
        mail: { ...DEFAULT_MAIL_ENDPOINTS, google: { imap: imapEp, smtp: smtpEp } },
      }),
    },
  };
}

describe.skipIf(!enabled)("메일 (GreenMail + Postgres)", () => {
  beforeAll(async () => {
    db = await createTestDatabase(TEST_DATABASE_URL ?? "");
    for (const a of accounts)
      await db.pool.query(
        "insert into connected_accounts (id, kind, label, identity, services, config) values ($1, $2, $3, $4, $5, $6)",
        [a.id, a.kind, a.label, a.identity, JSON.stringify(a.services), JSON.stringify(a.config)],
      );
    ctx = await createFakeCtx("mail", makeCtx());
    ctx.settings = { initialMessages: 500, notifyNew: true, idle: false };
    svc = new MailService(ctx, { fetch: fakeFetch, idle: false });
    ids = new IdentityService(svc);
    drafts = new DraftService(svc, ids);

    // 서버 쪽 초기 상태: 폴더와 메일 (다른 클라이언트가 만든 것처럼)
    await withExt(aliceUser, async (c) => {
      for (const p of ["Archive", "Trash", "Sent"]) await c.mailboxCreate(p);
      await c.append(
        "INBOX",
        await raw({
          from: "Bob <bob@example.test>",
          to: aliceUser,
          subject: "HTML 메일",
          date: new Date("2026-12-01T09:00:00Z"),
          html: '<p>안녕하세요</p><img src="https://tracker.example/p.gif"><script>alert(1)</script>',
          attach: true,
          messageId: `<html-${run}@example.test>`,
        }),
      );
      await c.append(
        "INBOX",
        await raw({
          from: "Carol <carol@example.test>",
          to: aliceUser,
          subject: "평문 메일",
          date: new Date("2026-12-02T09:00:00Z"),
          text: "두 번째 메일 본문입니다",
        }),
        ["\\Seen"],
      );
    });
    await withExt(gmailUser, async (c) => {
      await c.append(
        "INBOX",
        await raw({
          from: "Dave <dave@example.test>",
          to: `me-${run}@mydomain.test`,
          subject: "별칭으로 받은 메일",
          date: new Date("2026-12-03T09:00:00Z"),
          text: "별칭 주소로 왔습니다",
          messageId: `<alias-${run}@example.test>`,
        }),
      );
    });
  }, 60_000);

  afterAll(async () => {
    await svc?.stop();
    await ctx?.cleanup();
    await db?.drop();
  });

  it("T4.3/T4.12: 두 계정(IMAP 패스워드, Google XOAUTH2) 동기화 → 통합 받은편지함", async () => {
    const res = await svc.syncAll();
    expect(res.errors).toEqual([]);
    const ov = await svc.overview();
    expect(ov.accounts.map((a) => a.label).toSorted()).toEqual(["Alice IMAP", "Gmail"]);
    const aliceFolders = ov.accounts.find((a) => a.id === alice.id)?.folders ?? [];
    expect(aliceFolders.map((f) => f.specialUse)).toEqual(
      expect.arrayContaining(["inbox", "archive", "trash", "sent"]),
    );
    expect(aliceFolders.find((f) => f.specialUse === "inbox")).toMatchObject({
      total: 2,
      unread: 1,
    });

    const unified = await svc.list({ view: "unified", limit: 50 });
    expect(unified.items.map((m) => m.subject)).toEqual([
      "별칭으로 받은 메일",
      "평문 메일",
      "HTML 메일",
    ]);
    expect(unified.items[1]?.snippet).toBe("두 번째 메일 본문입니다");
    expect(unified.items[2]).toMatchObject({ hasAttachments: true, seen: false });
    // 계정별 보기
    const onlyGmail = await svc.list({ accountId: gmail.id, limit: 50 });
    expect(onlyGmail.items).toHaveLength(1);
    // 첫 동기화는 새 메일 알림을 보내지 않는다
    expect(notified.filter((n) => n.category === "mail.new")).toHaveLength(0);
  });

  it("T4.4/T4.5: 본문 정화, 원격 이미지 차단, 첨부 다운로드", async () => {
    const m = (await svc.list({ view: "unified", limit: 50, q: "HTML" })).items[0];
    expect(m).toBeDefined();
    const d = await svc.detail(m?.id ?? "", false);
    expect(d.html).toContain("안녕하세요");
    expect(d.html).not.toContain("tracker.example");
    expect(d.html).not.toContain("script");
    expect(d.blockedRemote).toBe(1);
    expect(d.attachments).toEqual([
      expect.objectContaining({ index: 0, filename: "보고서.txt", inline: false }),
    ]);
    const a = await svc.attachment(m?.id ?? "", 0);
    expect(a.content.toString()).toBe("첨부 내용");
    const allowed = await svc.detail(m?.id ?? "", true);
    expect(allowed.html).toContain("/api/modules/mail/proxy?u=https%3A%2F%2Ftracker.example");
  });

  it("T5.7: 받은 메시지와 원문 저장을 검색 인덱스에 알리고, 커넥터가 본문까지 문서를 만든다", async () => {
    const m = (await svc.list({ view: "unified", limit: 50, q: "HTML" })).items[0];
    const id = m?.id ?? "";
    const calls = ctx.searchCalls.filter((c) => c.op === "changed" && c.source === "mail");
    expect(calls.flatMap((c) => c.ids)).toContain(id);

    const connector = mailConnector(svc.store);
    const all: string[] = [];
    for await (const b of connector.scan()) all.push(...b);
    expect(all).toContain(id);
    // 앞 테스트에서 열어서 원문이 저장되어 있다 → 본문(text 부분)이 들어간다. 없는 ID는 결과에서 빠진다
    const docs = await connector.load([id, "00000000-0000-4000-8000-000000000000"]);
    expect(docs).toHaveLength(1);
    const doc = docs[0];
    expect(doc?.uri).toBe(`/app/mail?message=${id}`);
    expect((await svc.store.message(id))?.stored).toBe(true);
    expect(doc?.body).toContain("bob@example.test");
    expect(doc?.body).toContain("본문");
    expect(doc?.meta?.["folder"]).toBeTypeOf("string");
  });

  it("T4.11/Q4: 읽음/별표/이동/휴지통/영구 삭제를 원본 서버에 반영한다", async () => {
    const list = await svc.list({ accountId: alice.id, limit: 50 });
    const html = list.items.find((m) => m.subject === "HTML 메일");
    const plain = list.items.find((m) => m.subject === "평문 메일");
    if (html === undefined || plain === undefined) throw new Error("fixture");

    await svc.act({ ids: [html.id], action: "seen" });
    await svc.act({ ids: [html.id], action: "flag" });
    const flags = await withExt(aliceUser, async (c) => {
      const lock = await c.getMailboxLock("INBOX");
      try {
        const out: Record<string, string[]> = {};
        for await (const m of c.fetch("1:*", { envelope: true, flags: true }))
          out[m.envelope?.subject ?? ""] = [...(m.flags ?? [])];
        return out;
      } finally {
        lock.release();
      }
    });
    expect(flags["HTML 메일"]).toEqual(expect.arrayContaining(["\\Seen", "\\Flagged"]));
    expect((await svc.store.message(html.id))?.flagged).toBe(true);

    const archive = (await svc.store.folders([alice.id])).find((f) => f.path === "Archive");
    await svc.act({ ids: [plain.id], action: "move", folderId: archive?.id ?? "" });
    const moved = await svc.store.message(plain.id);
    expect(moved?.folderId).toBe(archive?.id);
    const archived = await withExt(aliceUser, (c) => c.status("Archive", { messages: true }));
    expect(archived && archived.messages).toBe(1);

    await svc.act({ ids: [html.id], action: "trash" });
    const trash = await svc.store.folderBySpecial(alice.id, "trash");
    expect((await svc.store.message(html.id))?.folderId).toBe(trash?.id);
    await expect(svc.act({ ids: [html.id], action: "trash" })).rejects.toThrow(/영구 삭제/);
    await svc.act({ ids: [html.id], action: "delete", confirm: true });
    expect(await svc.store.message(html.id)).toBeNull();
    const trashStatus = await withExt(aliceUser, (c) => c.status("Trash", { messages: true }));
    expect(trashStatus && trashStatus.messages).toBe(0);
  });

  it("다른 클라이언트의 변경(읽음/삭제/새 메일)을 반영하고 mail.new 알림을 보낸다 (T4.13)", async () => {
    await withExt(aliceUser, async (c) => {
      await c.append(
        "INBOX",
        await raw({
          from: "Erin <erin@example.test>",
          to: aliceUser,
          subject: "새로 온 메일",
          date: new Date(),
          text: "IDLE 없이도 동기화로 받는다",
        }),
      );
      await c.append(
        "INBOX",
        await raw({
          from: "x@example.test",
          to: aliceUser,
          subject: "곧 지울 메일",
          date: new Date(),
        }),
      );
    });
    await svc.syncOne(alice);
    const inbox = await svc.list({ accountId: alice.id, limit: 50 });
    expect(inbox.items.map((m) => m.subject)).toEqual(
      expect.arrayContaining(["새로 온 메일", "곧 지울 메일"]),
    );
    const news = notified.filter((n) => n.category === "mail.new");
    expect(news).toHaveLength(1);
    expect(news[0]?.title).toContain("새 메일");
    expect(news[0]?.link).toMatch(/^\/app\/mail\?message=/);

    await withExt(aliceUser, async (c) => {
      const lock = await c.getMailboxLock("INBOX");
      try {
        const found = await c.search({ subject: "곧 지울" }, { uid: true });
        if (Array.isArray(found)) await c.messageDelete(found.join(","), { uid: true });
        const fresh = await c.search({ subject: "새로 온" }, { uid: true });
        if (Array.isArray(fresh))
          await c.messageFlagsAdd(fresh.join(","), ["\\Seen"], { uid: true });
      } finally {
        lock.release();
      }
    });
    await svc.syncOne(alice);
    const after = await svc.list({ accountId: alice.id, limit: 50 });
    expect(after.items.map((m) => m.subject)).not.toContain("곧 지울 메일");
    expect(after.items.find((m) => m.subject === "새로 온 메일")?.seen).toBe(true);
  });

  it("UIDVALIDITY가 바뀌면 폴더를 다시 받는다", async () => {
    const inbox = await svc.store.folderBySpecial(alice.id, "inbox");
    if (inbox === null) throw new Error("no inbox");
    const before = await svc.list({ folderId: inbox.id, limit: 50 });
    await svc.store.updateFolder(inbox.id, { uidValidity: 1 });
    await svc.syncOne(alice);
    const after = await svc.list({ folderId: inbox.id, limit: 50 });
    expect(after.items.map((m) => m.subject).toSorted()).toEqual(
      before.items.map((m) => m.subject).toSorted(),
    );
    expect(after.items[0]?.id).not.toBe(before.items[0]?.id);
  });

  it("IDLE: 받은편지함에 새 메일이 오면 곧바로 동기화한다", async () => {
    const live = new MailService(ctx, { fetch: fakeFetch, idle: true });
    ctx.settings = { initialMessages: 500, notifyNew: true, idle: true };
    try {
      await live.refreshIdle();
      expect(live.idle.watching().toSorted()).toEqual([alice.id, gmail.id].toSorted());
      await new Promise((r) => setTimeout(r, 2500));
      await withExt(gmailUser, async (c) => {
        await c.append(
          "INBOX",
          await raw({
            from: "push@example.test",
            to: gmailUser,
            subject: "IDLE 푸시",
            date: new Date(),
          }),
        );
      });
      let found = false;
      for (let i = 0; i < 40 && !found; i++) {
        await new Promise((r) => setTimeout(r, 250));
        found = (await live.list({ accountId: gmail.id, limit: 50 })).items.some(
          (m) => m.subject === "IDLE 푸시",
        );
      }
      expect(found).toBe(true);
    } finally {
      await live.stop();
      ctx.settings = { initialMessages: 500, notifyNew: true, idle: false };
    }
  }, 20_000);

  it("T4.15/T4.16: 기본 Identity 자동 생성, Gmail 별칭 가져오기(sendAs.list)", async () => {
    const res = await ids.list();
    expect(res.items.map((i) => [i.address, i.sendVia.kind, i.auto])).toEqual(
      expect.arrayContaining([
        [aliceUser, "smtp", true],
        [gmailUser, "gmail-alias", true],
      ]),
    );
    expect(res.items.find((i) => i.address === aliceUser)?.sentCopy).toBe("append");
    const imported = await ids.importGmail(gmail.id);
    expect(imported.imported.find((i) => i.address === `me-${run}@mydomain.test`)).toEqual({
      address: `me-${run}@mydomain.test`,
      verification: "accepted",
      smtpHost: "smtp.mailgun.org",
    });
    const alias = (await ids.rows()).find((r) => r.address === `me-${run}@mydomain.test`);
    expect(alias).toMatchObject({
      sendKind: "gmail-alias",
      sentCopy: "none",
      receiveAccountId: gmail.id,
    });
    expect(alias?.signature).toContain("<b>서명</b>");
    expect(alias?.signature).not.toContain("onerror");
    expect(
      (await ids.rows()).find((r) => r.address === "pending@mydomain.test")?.verification,
    ).toBe("pending");
  });

  it("T4.20 + 방식 A: 별칭으로 받은 메일에 답장하면 그 별칭이 From, Gmail API로 발송", async () => {
    await svc.syncOne(gmail);
    const src = (await svc.list({ accountId: gmail.id, limit: 50 })).items.find(
      (m) => m.subject === "별칭으로 받은 메일",
    );
    const d = await drafts.create({ mode: "reply", sourceMessageId: src?.id });
    const identity = await ids.row(d.identityId ?? "");
    expect(identity?.address).toBe(`me-${run}@mydomain.test`);
    expect(d.to).toEqual([{ name: "Dave", address: "dave@example.test" }]);
    expect(d.subject).toBe("Re: 별칭으로 받은 메일");
    expect(d.html).toContain("님이 작성");
    await drafts.patch(d.id, {
      bcc: [{ name: "", address: "audit@example.test" }],
      html: `<p>답장입니다</p>${d.html}`,
    });
    fetches.length = 0;
    const sent = await drafts.send(d.id);
    expect(sent).toMatchObject({ ok: true, via: "gmail-alias", savedToSent: true });
    const call = fetches.find(
      (f) => f.url === "https://gmail.mock/gmail/v1/users/me/messages/send",
    );
    const rawBody = call?.init?.body;
    const body: unknown = JSON.parse(typeof rawBody === "string" ? rawBody : "{}");
    const rawB64 =
      typeof body === "object" && body !== null && "raw" in body ? String(body.raw) : "";
    const mime = Buffer.from(rawB64, "base64url");
    const parsed = await simpleParser(mime);
    expect(parsed.from?.value[0]?.address).toBe(`me-${run}@mydomain.test`);
    expect(parsed.inReplyTo).toBe(`<alias-${run}@example.test>`);
    // Gmail API는 Bcc 헤더로 숨은 참조를 보낸다 (Gmail이 보낼 때 지운다)
    expect(mime.toString()).toMatch(/^Bcc: audit@example\.test/m);
    expect(new Headers(call?.init?.headers).get("authorization")).toBe("Bearer mock-access-token");
    await expect(drafts.get(d.id)).rejects.toThrow(/초안/);
    expect(ctx.audits.some((a) => a.action === "send")).toBe(true);
    expect(
      notified.some((n) => n.category === "mail.send" && n.title === "메일을 보냈습니다"),
    ).toBe(true);
  });

  it("방식 B: SMTP 발송 + 보낸편지함 APPEND 사본, 첨부(업로드/파일 볼륨)", async () => {
    const rcpt = `rcpt-${run}@example.test`;
    const identity = (await ids.rows()).find((r) => r.address === aliceUser);
    const d = await drafts.create({ mode: "new", to: [{ name: "받는이", address: rcpt }] });
    await drafts.patch(d.id, {
      identityId: identity?.id ?? null,
      subject: "SMTP 발송 테스트",
      html: "<p>본문</p>",
    });
    await drafts.addUpload(d.id, "메모.txt", "text/plain", Buffer.from("업로드 첨부"));
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(`${ctx.paths.data}/files/Docs`, { recursive: true });
    await writeFile(`${ctx.paths.data}/files/Docs/계획.md`, "# 계획");
    await drafts.addFile(d.id, "/Docs/계획.md");
    await expect(drafts.addFile(d.id, "/../../etc/passwd")).rejects.toThrow(/상위|경로|\.\./);
    const sent = await drafts.send(d.id);
    expect(sent).toMatchObject({ via: "smtp", savedToSent: true });

    const received = await withExt(rcpt, async (c) => {
      const lock = await c.getMailboxLock("INBOX");
      try {
        const m = await c.fetchOne("*", { source: true });
        return m === false ? null : await simpleParser(m.source ?? Buffer.alloc(0));
      } finally {
        lock.release();
      }
    });
    expect(received?.subject).toBe("SMTP 발송 테스트");
    expect(received?.attachments.map((a) => a.filename).toSorted()).toEqual([
      "계획.md",
      "메모.txt",
    ]);
    const sentBox = await withExt(aliceUser, (c) => c.status("Sent", { messages: true }));
    expect(sentBox && sentBox.messages).toBe(1);
  });

  it("방식 C: Mailgun API (messages.mime)와 발송 실패 기록", async () => {
    const mg: AccountInfo = {
      ...alice,
      id: randomUUID(),
      kind: "mailgun",
      label: "Mailgun",
      identity: "mg.mydomain.test",
      services: ["send"],
      config: { domain: "mg.mydomain.test", region: "eu", method: "api", smtpUsername: null },
    };
    accounts.push(mg);
    await db.pool.query(
      "insert into connected_accounts (id, kind, label, identity, services, config) values ($1, 'mailgun', 'Mailgun', $2, $3, $4)",
      [mg.id, mg.identity, JSON.stringify(mg.services), JSON.stringify(mg.config)],
    );
    const getCredentials = ctx.accounts.getCredentials;
    ctx.accounts.getCredentials = (id) =>
      id === mg.id ? Promise.resolve({ kind: "mailgun", secret: "key-123" }) : getCredentials(id);
    const ident = await ids.create({
      address: "news@mydomain.test",
      displayName: "소식",
      signature: "",
      receiveAccountId: alice.id,
      sendVia: { kind: "mailgun-api", accountId: mg.id },
      sentCopy: "none",
      isDefault: false,
    });
    await expect(
      ids.create({
        address: "x@mydomain.test",
        displayName: "",
        signature: "",
        receiveAccountId: null,
        sendVia: { kind: "gmail-alias", accountId: mg.id },
        sentCopy: "none",
        isDefault: false,
      }),
    ).rejects.toThrow(/보낼 수 없습니다/);
    const d = await drafts.create({
      mode: "new",
      to: [{ name: "", address: "list@example.test" }],
    });
    await drafts.patch(d.id, { identityId: ident.id, subject: "뉴스레터" });
    fetches.length = 0;
    expect(await drafts.send(d.id)).toMatchObject({ via: "mailgun-api" });
    const call = fetches.find((f) => f.url.includes("messages.mime"));
    expect(call?.url).toBe(
      `${DEFAULT_MAIL_ENDPOINTS.mailgunApi.eu}/v3/mg.mydomain.test/messages.mime`,
    );
    const form = call?.init?.body;
    expect(form instanceof FormData && form.get("to")).toBe("list@example.test");
    expect(new Headers(call?.init?.headers).get("authorization")).toBe(
      `Basic ${Buffer.from("api:key-123").toString("base64")}`,
    );

    // 받는 사람이 없으면 보내지 않는다
    const empty = await drafts.create({ mode: "new" });
    await drafts.patch(empty.id, { identityId: ident.id });
    await expect(drafts.send(empty.id)).rejects.toThrow(/받는 사람/);
  });
});
