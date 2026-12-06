import { describe, expect, it } from "vitest";
import { parseVcards } from "./vcard.ts";
import { vcard21To30 } from "./vcard21.ts";

// T8.11: Android(KDE Connect 연락처 플러그인)가 보내는 vCard 2.1

const ANDROID = [
  "BEGIN:VCARD",
  "VERSION:2.1",
  "N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=ED=99=8D;=EA=B8=B8=EB=8F=99;;;",
  "FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=ED=99=8D=EA=B8=B8=EB=8F=99",
  "TEL;CELL;PREF:010-1234-5678",
  "TEL;HOME:02-123-4567",
  "EMAIL;HOME:gil@example.com",
  "NOTE;ENCODING=QUOTED-PRINTABLE:=EC=B2=AB =EC=A4=84=0A=EB=91=98=EC=A7=B8 =",
  "=EC=A4=84",
  "X-KDECONNECT-ID-DEV-abc:101",
  "X-KDECONNECT-TIMESTAMP:1700000000",
  "END:VCARD",
].join("\n");

describe("vCard 2.1 → 3.0", () => {
  it("값 없는 매개변수를 TYPE=으로, QP/CHARSET을 풀고 VERSION을 3.0으로", () => {
    const out = vcard21To30(ANDROID);
    expect(out).toContain("VERSION:3.0");
    expect(out).toContain("FN:홍길동");
    expect(out).toContain("N:홍;길동;;;");
    expect(out).toContain("TEL;TYPE=CELL;TYPE=PREF:010-1234-5678");
    expect(out).toContain("NOTE:첫 줄\\n둘째 줄");
    expect(out).not.toMatch(/QUOTED-PRINTABLE|CHARSET/);
  });
  it("2.1 카드를 연락처로 읽는다 (여러 장, 깨진 카드는 그 카드만 버린다)", () => {
    const text = [
      ANDROID,
      "BEGIN:VCARD\nVERSION:2.1\nFN:이폰수\nTEL;CELL:010-7777-8888\nEND:VCARD",
      "BEGIN:VCARD\nVERSION:3.0\nFN:김삼점영\nTEL;TYPE=CELL:010-3333-0000\nEND:VCARD",
      "BEGIN:VCARD\nthis is : broken ;;; \nEND:VCARD",
    ].join("\r\n");
    const cards = parseVcards(text);
    const names = cards.map((c) => c.contact.fn);
    expect(names).toEqual(expect.arrayContaining(["홍길동", "이폰수", "김삼점영"]));
    const hong = cards.find((c) => c.contact.fn === "홍길동");
    expect(hong?.contact.phones.map((p) => p.value)).toContain("010-1234-5678");
    expect(hong?.contact.emails.map((e) => e.value)).toContain("gil@example.com");
  });
  it("3.0 카드는 그대로 둔다", () => {
    const v3 = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:A\r\nEND:VCARD";
    expect(vcard21To30(v3)).toBe(v3);
  });
});
