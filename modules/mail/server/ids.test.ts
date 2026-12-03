import { describe, expect, it } from "vitest";
import {
  checkUid,
  cleanAddresses,
  contentDisposition,
  folderName,
  headerValue,
  normalizeMailboxPath,
  normalizeMessageId,
  parseReferences,
  safeDownloadType,
  safeFilename,
  specialUseOf,
  uidSet,
} from "./ids.ts";

// 🔒 T4.14: 외부 식별자(메일 ID, 폴더명, 주소, 파일 이름) 정규화/검증

describe("UID", () => {
  it("양의 32비트 정수만", () => {
    expect(checkUid(1)).toBe(1);
    expect(checkUid(0xffff_ffff)).toBe(0xffff_ffff);
    for (const bad of [0, -1, 1.5, 2 ** 32, Number.NaN, "1", null])
      expect(() => checkUid(bad)).toThrow(/UID/);
  });

  it("sequence-set은 정렬/중복 제거, 주입 불가", () => {
    expect(uidSet([5, 1, 5, 3])).toBe("1,3,5");
    expect(() => uidSet([])).toThrow(/UID/);
    expect(uidSet([1, Number.parseInt("1:*")])).toBe("1");
    expect(() => uidSet([Number("1 OR 2")])).toThrow(/UID/);
  });
});

describe("메일함 경로", () => {
  it("제어 문자/빈 값/과도한 길이를 거부하고 NFC로 맞춘다", () => {
    expect(normalizeMailboxPath("보낸편지함".normalize("NFD"))).toBe("보낸편지함");
    expect(() => normalizeMailboxPath("INBOX\r\nA1 DELETE INBOX")).toThrow(/제어 문자/);
    expect(() => normalizeMailboxPath("a\u0000b")).toThrow(/제어 문자/);
    expect(() => normalizeMailboxPath("")).toThrow(/길이/);
    expect(() => normalizeMailboxPath("x".repeat(1001))).toThrow(/길이/);
    expect(() => normalizeMailboxPath(42)).toThrow(/문자열/);
  });

  it("표시 이름과 special-use", () => {
    expect(folderName("INBOX", "/")).toBe("받은편지함");
    expect(folderName("[Gmail]/Sent Mail", "/")).toBe("Sent Mail");
    expect(specialUseOf(undefined, "inbox")).toBe("inbox");
    expect(specialUseOf("\\Sent", "Sent Items")).toBe("sent");
    expect(specialUseOf("\\All", "[Gmail]/All Mail")).toBe("all");
    expect(specialUseOf("\\Unknown", "x")).toBeNull();
  });
});

describe("Message-ID / References", () => {
  it("꺾쇠를 벗기고 공백/제어 문자/꺾쇠가 남으면 버린다", () => {
    expect(normalizeMessageId("<abc@x.example>")).toBe("abc@x.example");
    expect(normalizeMessageId("<a b@x>")).toBeNull();
    expect(normalizeMessageId("<a\r\nBcc: evil@x>")).toBeNull();
    expect(normalizeMessageId("")).toBeNull();
    expect(normalizeMessageId(undefined)).toBeNull();
  });

  it("References는 중복 제거, 최대 50개", () => {
    expect(parseReferences("<a@x> <b@x>\r\n <a@x>")).toEqual(["a@x", "b@x"]);
    const many = Array.from({ length: 80 }, (_, i) => `<m${i}@x>`).join(" ");
    const refs = parseReferences(many);
    expect(refs).toHaveLength(50);
    expect(refs.at(-1)).toBe("m79@x");
  });
});

describe("주소", () => {
  it("형식이 틀린 주소는 버리고 이름의 제어 문자는 지운다", () => {
    expect(
      cleanAddresses([
        { name: "홍길동\r\nBcc: x@evil", address: "Hong@Example.com" },
        { name: "", address: "not-an-address" },
        { address: undefined },
      ]),
    ).toEqual([{ name: "홍길동  Bcc: x@evil", address: "hong@example.com" }]);
  });

  it("헤더 값의 줄바꿈 거부", () => {
    expect(headerValue("안녕하세요", "제목")).toBe("안녕하세요");
    expect(() => headerValue("hi\r\nBcc: a@b", "제목")).toThrow(/줄바꿈/);
  });
});

describe("첨부 파일 이름/다운로드", () => {
  it("경로 구분자/제어 문자/앞 점을 지운다", () => {
    expect(safeFilename("../../etc/passwd")).toBe("_.._etc_passwd");
    expect(safeFilename("..\\..\\boot.ini")).toBe("_.._boot.ini");
    expect(safeFilename("a\u0000b\r\n.txt")).toBe("a_b__.txt");
    expect(safeFilename("")).toBe("attachment");
    expect(safeFilename(undefined, "x.bin")).toBe("x.bin");
  });

  it("Content-Disposition은 RFC 5987, 따옴표 주입 불가", () => {
    const h = contentDisposition('보고서"; x=1.pdf', "attachment");
    expect(h).toMatch(/^attachment; filename="[^"]*"; filename\*=UTF-8''/);
    expect(h).not.toContain('"; x=1');
  });

  it("위험한 형식은 내려받기 전용", () => {
    expect(safeDownloadType("text/html")).toBe("application/octet-stream");
    expect(safeDownloadType("image/svg+xml")).toBe("application/octet-stream");
    expect(safeDownloadType("application/xhtml+xml")).toBe("application/octet-stream");
    expect(safeDownloadType("image/png")).toBe("image/png");
    expect(safeDownloadType("application/pdf")).toBe("application/pdf");
  });
});
