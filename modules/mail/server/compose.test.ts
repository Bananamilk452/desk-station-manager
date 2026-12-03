import { simpleParser } from "mailparser";
import { describe, expect, it } from "vitest";
import {
  buildMime,
  envelopeOf,
  initialBody,
  quoteBlock,
  replyRecipients,
  replySubject,
  type OutgoingMessage,
} from "./compose.ts";

// 작성/답장/전달 (T4.9, T4.10, ADR 025)

const me = { name: "", address: "me@example.com" };
const alice = { name: "Alice", address: "alice@example.com" };
const bob = { name: "Bob", address: "bob@example.com" };
const carol = { name: "", address: "carol@example.com" };

function msg(over: Partial<OutgoingMessage> = {}): OutgoingMessage {
  return {
    from: { name: "나", address: "me@mydomain.com" },
    to: [alice],
    cc: [bob],
    bcc: [carol],
    subject: "회의 자료 📎",
    html: "<p>안녕하세요 <b>앨리스</b></p>",
    inReplyTo: "orig@x.example",
    references: ["root@x.example", "orig@x.example"],
    attachments: [
      { filename: "자료.txt", contentType: "text/plain", content: Buffer.from("데이터") },
    ],
    messageId: "new-1@mydomain.com",
    date: new Date("2026-12-03T00:00:00Z"),
    ...over,
  };
}

describe("답장 받는 사람/제목", () => {
  const src = { from: [alice], to: [me, bob], cc: [carol], replyTo: [] };
  const own = new Set(["me@example.com"]);

  it("답장은 보낸 사람(Reply-To 우선)에게", () => {
    expect(replyRecipients(src, "reply", own)).toEqual({ to: [alice], cc: [] });
    expect(replyRecipients({ ...src, replyTo: [bob] }, "reply", own).to).toEqual([bob]);
  });

  it("전체 답장은 내 주소를 빼고 원래 받는 사람/참조를 참조로", () => {
    expect(replyRecipients(src, "replyAll", own)).toEqual({ to: [alice], cc: [bob, carol] });
  });

  it("내가 보낸 메일에 답장하면 원래 받는 사람에게", () => {
    expect(
      replyRecipients({ from: [me], to: [alice], cc: [], replyTo: [] }, "reply", own).to,
    ).toEqual([alice]);
  });

  it("제목 접두사는 한 번만", () => {
    expect(replySubject("회의", "reply")).toBe("Re: 회의");
    expect(replySubject("RE: 회의", "replyAll")).toBe("RE: 회의");
    expect(replySubject("회의", "forward")).toBe("Fwd: 회의");
    expect(replySubject("Fwd: 회의", "forward")).toBe("Fwd: 회의");
  });

  it("인용과 서명", () => {
    const q = quoteBlock(
      "reply",
      { from: [alice], to: [me], cc: [], date: new Date("2026-12-03T01:00:00Z"), subject: "s" },
      "<p>원문</p>",
      "Asia/Seoul",
    );
    expect(q).toContain("Alice &lt;alice@example.com&gt; 님이 작성");
    expect(q).toContain("<blockquote");
    expect(initialBody("<p>서명</p>", q)).toMatch(/^<p><\/p><p>--<\/p><p>서명<\/p><p><\/p><p>/);
    const f = quoteBlock(
      "forward",
      { from: [alice], to: [me], cc: [bob], date: new Date(), subject: "<script>" },
      "<p>원문</p>",
      "UTC",
    );
    expect(f).toContain("전달된 메일");
    expect(f).toContain("&lt;script&gt;");
  });
});

describe("MIME 작성", () => {
  it("답장 헤더, 첨부, 한글 제목, Bcc 처리", async () => {
    const withBcc = await buildMime(msg(), { keepBcc: true });
    const withoutBcc = await buildMime(msg(), { keepBcc: false });
    const a = await simpleParser(withBcc);
    const b = await simpleParser(withoutBcc);
    expect(a.subject).toBe("회의 자료 📎");
    expect(a.messageId).toBe("<new-1@mydomain.com>");
    expect(a.inReplyTo).toBe("<orig@x.example>");
    expect(a.references).toEqual(["<root@x.example>", "<orig@x.example>"]);
    expect(a.attachments[0]?.filename).toBe("자료.txt");
    expect(a.attachments[0]?.content.toString()).toBe("데이터");
    expect(a.text).toContain("안녕하세요 앨리스");
    expect(withBcc.toString()).toMatch(/^Bcc: carol@example\.com/m);
    expect(withoutBcc.toString()).not.toMatch(/^Bcc:/m);
    expect(b.html).toContain("<b>앨리스</b>");
  });

  it("봉투는 To+Cc+Bcc(+사본 BCC), 중복 제거", () => {
    expect(envelopeOf(msg({ cc: [alice] }), ["Me@MyDomain.com"])).toEqual({
      from: "me@mydomain.com",
      to: ["alice@example.com", "carol@example.com", "me@mydomain.com"],
    });
  });

  it("🔒 헤더 주입(줄바꿈)과 받는 사람 없음을 거부한다", async () => {
    await expect(
      buildMime(msg({ subject: "hi\r\nBcc: evil@x" }), { keepBcc: false }),
    ).rejects.toThrow(/줄바꿈/);
    await expect(
      buildMime(msg({ to: [{ name: "x\nBcc: evil@x", address: "a@b.c" }] }), { keepBcc: false }),
    ).rejects.toThrow(/줄바꿈/);
    await expect(
      buildMime(msg({ to: [{ name: "", address: "a@b.c\r\nBcc: e@x" }] }), { keepBcc: false }),
    ).rejects.toThrow(/줄바꿈/);
    await expect(buildMime(msg({ to: [], cc: [], bcc: [] }), { keepBcc: false })).rejects.toThrow(
      /받는 사람/,
    );
  });
});
