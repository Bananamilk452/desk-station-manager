import { createFakeCtx, type FakeCtx } from "@desk/module-files/test-ctx";
import { DavClient } from "@desk/dav";
import { afterEach, describe, expect, it } from "vitest";
import { parseCsv } from "./csv.ts";
import { mapPerson } from "./google.ts";
import { formatPhone, isSubset, keysOf, matchReasons, mergeContacts, toE164 } from "./normalize.ts";
import { ContactsService } from "./service.ts";
import { buildVcard, emptyContact, foldLine, parseVcards, updateVcard } from "./vcard.ts";

// 연락처: vCard ↔ JSON (T3.25), 전화번호 (T3.26), CSV (T3.29), Google People (T3.31), 중복/병합 (T3.32),
// Radicale 왕복 (TEST_RADICALE_URL)

const RADICALE = process.env["TEST_RADICALE_URL"];

const VCF = [
  "BEGIN:VCARD",
  "VERSION:3.0",
  "UID:hong-1",
  "FN:홍길동",
  "N:홍;길동;;;",
  "TEL;TYPE=CELL,VOICE:010-1234-5678",
  "TEL;TYPE=WORK:+1 (415) 555-0100",
  "EMAIL;TYPE=INTERNET,HOME:hong@example.com",
  "ADR;TYPE=HOME:;;강남대로 1\\, 2층;서울;;06000;대한민국",
  "ORG:활빈당",
  "BDAY:1990-05-05",
  "NOTE:줄1\\n줄2",
  "PHOTO;ENCODING=b;TYPE=JPEG:AAAA",
  "item1.X-ABLabel:친구",
  "END:VCARD",
  "BEGIN:VCARD",
  "VERSION:4.0",
  "UID:urn:uuid:kim",
  "FN:Kim Minji",
  "TEL;VALUE=uri;TYPE=cell:tel:+82-10-2222-3333",
  "BDAY:--0101",
  "END:VCARD",
  "",
].join("\r\n");

describe("vCard (T3.25)", () => {
  it("v3/v4를 읽는다", () => {
    const [hong, kim] = parseVcards(VCF);
    expect(hong?.uid).toBe("hong-1");
    expect(hong?.contact).toMatchObject({
      fn: "홍길동",
      n: { family: "홍", given: "길동" },
      org: "활빈당",
      birthday: "1990-05-05",
      note: "줄1\n줄2",
      emails: [{ value: "hong@example.com", type: "home" }],
      phones: [
        { value: "010-1234-5678", type: "cell" },
        { value: "+1 (415) 555-0100", type: "work" },
      ],
      addresses: [
        {
          type: "home",
          street: "강남대로 1, 2층",
          locality: "서울",
          postalCode: "06000",
          country: "대한민국",
        },
      ],
    });
    expect(kim?.contact).toMatchObject({
      fn: "Kim Minji",
      birthday: "--01-01",
      phones: [{ value: "+82-10-2222-3333", type: "cell" }],
    });
  });

  it("쓴 것을 다시 읽으면 같은 값 (이스케이프/줄 접기)", () => {
    const c = {
      ...emptyContact(),
      fn: "이순신",
      n: { family: "이", given: "순신", additional: "", prefix: "", suffix: "" },
      note: "a;b,c\n두 번째 줄 ".repeat(10),
      phones: [{ value: "010-9999-8888", type: "cell" }],
    };
    const text = buildVcard("u1", c);
    for (const line of text.split("\r\n"))
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(parseVcards(text)[0]?.contact).toMatchObject({
      fn: "이순신",
      note: c.note,
      phones: c.phones,
    });
  });

  it("원본을 고칠 때 PHOTO, X-*, 그룹 속성은 보존한다", () => {
    const [hong] = parseVcards(VCF);
    const updated = updateVcard(
      VCF.split("BEGIN:VCARD")[1] === undefined
        ? null
        : `BEGIN:VCARD${VCF.split("BEGIN:VCARD")[1]}`,
      "hong-1",
      {
        ...(hong?.contact ?? emptyContact()),
        org: "의적단",
      },
    );
    expect(updated).toContain("PHOTO;ENCODING=b;TYPE=JPEG:AAAA");
    expect(updated).toContain("item1.X-ABLabel:친구");
    expect(updated).toContain("ORG:의적단");
    expect(updated).not.toContain("ORG:활빈당");
    expect(updated.match(/^UID:/gm)).toHaveLength(1);
  });

  it("줄 접기는 UTF-8 문자 중간에서 자르지 않는다", () => {
    const folded = foldLine(`NOTE:${"가".repeat(60)}`);
    for (const part of folded.split("\r\n "))
      expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75);
    expect(folded.replaceAll("\r\n ", "")).toBe(`NOTE:${"가".repeat(60)}`);
  });
});

describe("전화번호 정규화 (T3.26)", () => {
  it("국내/국제 번호 → E.164", () => {
    expect(toE164("010-1234-5678", "KR")).toBe("+821012345678");
    expect(toE164("+82 10 1234 5678", "KR")).toBe("+821012345678");
    expect(toE164("(415) 555-0100", "US")).toBe("+14155550100");
    expect(toE164("02-123-4567", "KR")).toBe("+8221234567");
    expect(toE164("hello", "KR")).toBeNull();
    expect(formatPhone("+821012345678", "KR")).toBe("010-1234-5678");
  });
});

describe("CSV (T3.29)", () => {
  it("Google 연락처 새 형식 (::: 여러 값, 라벨)", () => {
    const csv = [
      "First Name,Middle Name,Last Name,Nickname,Birthday,Notes,Labels,E-mail 1 - Label,E-mail 1 - Value,Phone 1 - Label,Phone 1 - Value,Phone 2 - Label,Phone 2 - Value,Address 1 - Label,Address 1 - Street,Address 1 - City,Address 1 - Postal Code,Organization Name,Organization Title",
      "길동,,홍,,1990-05-05,메모,* myContacts,* Home,hong@example.com ::: hong@work.com,Mobile,010-1234-5678,Work,02-555-1234,Home,강남대로 1,서울,06000,활빈당,대장",
      "Minji,,Kim,,,,,,,Mobile,+82 10 2222 3333,,,,,,,,",
    ].join("\n");
    const { contacts, warnings } = parseCsv(`\uFEFF${csv}`);
    expect(warnings).toEqual([]);
    expect(contacts).toHaveLength(2);
    expect(contacts[0]).toMatchObject({
      fn: "홍길동",
      org: "활빈당",
      title: "대장",
      birthday: "1990-05-05",
      emails: [
        { value: "hong@example.com", type: "home" },
        { value: "hong@work.com", type: "home" },
      ],
      phones: [
        { value: "010-1234-5678", type: "cell" },
        { value: "02-555-1234", type: "work" },
      ],
      addresses: [{ street: "강남대로 1", locality: "서울", postalCode: "06000", type: "home" }],
    });
    expect(contacts[1]?.fn).toBe("Minji Kim");
  });

  it("Google 옛 형식과 간단한 표", () => {
    const old =
      "Name,Given Name,Family Name,E-mail 1 - Type,E-mail 1 - Value,Phone 1 - Type,Phone 1 - Value\n이순신,순신,이,* Other,lee@example.com,Mobile,010-3333-4444\n";
    expect(parseCsv(old).contacts[0]).toMatchObject({
      fn: "이순신",
      emails: [{ value: "lee@example.com" }],
      phones: [{ type: "cell" }],
    });
    const simple = "이름,전화번호,이메일\n강감찬,010-5555-6666,kang@example.com\n";
    expect(parseCsv(simple).contacts[0]).toMatchObject({
      fn: "강감찬",
      phones: [{ value: "010-5555-6666" }],
    });
    expect(parseCsv("foo,bar\n1,2\n").warnings[0]).toContain("찾지 못했습니다");
  });
});

describe("Google People (T3.31)", () => {
  it("person → 연락처", () => {
    expect(
      mapPerson({
        resourceName: "people/c1",
        names: [{ displayName: "홍길동", familyName: "홍", givenName: "길동" }],
        phoneNumbers: [{ value: "010-1234-5678", type: "mobile" }],
        emailAddresses: [{ value: "hong@gmail.com", type: "home" }],
        birthdays: [{ date: { month: 5, day: 5 } }],
        organizations: [{ name: "활빈당" }],
      }),
    ).toMatchObject({
      fn: "홍길동",
      birthday: "--05-05",
      phones: [{ type: "cell" }],
      org: "활빈당",
    });
    expect(mapPerson({ resourceName: "people/x" })).toBeNull();
  });
});

describe("중복 감지/병합 (T3.32)", () => {
  const a = {
    ...emptyContact(),
    fn: "홍길동",
    phones: [{ value: "010-1234-5678", type: "cell" }],
    emails: [{ value: "Hong@Example.com", type: "" }],
  };
  const b = {
    ...emptyContact(),
    fn: "길동이",
    phones: [{ value: "+82 10 1234 5678", type: "" }],
    org: "활빈당",
  };
  const c = { ...emptyContact(), fn: "홍 길동" };

  it("전화(E.164)/이메일(대소문자 무시)/이름(공백 무시) 일치", () => {
    expect(matchReasons(keysOf(a, "KR"), keysOf(b, "KR"))).toEqual(["phone"]);
    expect(matchReasons(keysOf(a, "KR"), keysOf(c, "KR"))).toEqual(["name"]);
    expect(
      matchReasons(
        keysOf(a, "KR"),
        keysOf(
          { ...emptyContact(), fn: "x", emails: [{ value: "hong@example.com ", type: "" }] },
          "KR",
        ),
      ),
    ).toEqual(["email"]);
  });

  it("합치기: 목록은 합집합(같은 번호는 하나), 빈 칸만 채움", () => {
    const m = mergeContacts(a, b, "KR");
    expect(m.fn).toBe("홍길동");
    expect(m.org).toBe("활빈당");
    expect(m.phones).toHaveLength(1);
    expect(isSubset(m, b, "KR")).toBe(true);
    expect(isSubset(a, b, "KR")).toBe(false);
  });
});

let ctx: FakeCtx;
afterEach(async () => {
  await ctx?.cleanup();
});

describe.skipIf(RADICALE === undefined)("Radicale 왕복 (T3.27, T3.28, T3.30, T3.32)", () => {
  it("만들기/고치기/지우기, 폰(CardDAV)에서 바꾼 내용 반영, 가져오기 미리보기/병합", async () => {
    const home = `${RADICALE ?? ""}/desk/`;
    const headers = { "X-Remote-User": "desk" };
    const client = new DavClient({ serverUrl: home, headers });
    await client.delete(`${home}contacts/`);
    ctx = await createFakeCtx("contacts", { localDav: { homeUrl: home, headers } });
    const svc = new ContactsService(ctx);
    await svc.ensureAddressBook();

    const hong = await svc.create({
      ...emptyContact(),
      fn: "홍길동",
      phones: [{ value: "010-1234-5678", type: "cell" }],
    });
    expect(hong.phonesE164).toEqual(["+821012345678"]);
    await svc.update(hong.uid, { ...hong, emails: [{ value: "hong@example.com", type: "home" }] });

    // 폰이 /dav로 추가한 연락처 (DAVx⁵ 시뮬레이션)
    await client.put(
      `${home}contacts/phone-1.vcf`,
      "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:phone-1\r\nFN:이순신\r\nTEL;TYPE=CELL:010-3333-4444\r\nEND:VCARD\r\n",
      "text/vcard",
      { create: true },
    );
    await svc.sync(true);
    expect((await svc.list()).map((c) => c.fn)).toEqual(["이순신", "홍길동"]);
    expect((await svc.lookup("3333")).map((c) => c.name)).toEqual(["이순신"]);
    expect((await svc.lookup("홍")).map((c) => c.name)).toEqual(["홍길동"]);

    // .vcf 가져오기: 같은 번호(형식만 다름) → merge 제안, 새 사람 → create, 같은 내용 → skip
    const vcf = [
      "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:길동\r\nTEL:+82 10 1234 5678\r\nORG:활빈당\r\nEND:VCARD",
      "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:강감찬\r\nTEL:010-5555-6666\r\nEND:VCARD",
      "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:강감찬\r\nEMAIL:kang@example.com\r\nTEL:01055556666\r\nEND:VCARD",
      "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:이순신\r\nTEL;TYPE=CELL:010-3333-4444\r\nEND:VCARD",
    ].join("\r\n");
    const preview = await svc.preview("vcf", { text: vcf });
    expect(preview.collapsed).toBe(1);
    expect(
      preview.items.map((i) => [i.contact.fn, i.suggested, i.matches[0]?.reasons ?? []]),
    ).toEqual([
      ["길동", "merge", ["phone"]],
      ["강감찬", "create", []],
      ["이순신", "skip", ["phone", "name"]],
    ]);
    expect(preview.items[0]?.merged).toMatchObject({ fn: "홍길동", org: "활빈당" });
    expect(preview.items[1]?.contact.emails).toHaveLength(1);

    const res = await svc.commit(
      preview.items.map((i) => ({
        action: i.suggested,
        contact: i.contact,
        mergeUid: i.matches[0]?.uid ?? null,
      })),
    );
    expect(res).toEqual({ created: 1, merged: 1, skipped: 1, failed: 0 });
    const after = await svc.list();
    expect(after.map((c) => c.fn)).toEqual(["강감찬", "이순신", "홍길동"]);
    expect(after.find((c) => c.fn === "홍길동")?.org).toBe("활빈당");

    // 기존 연락처 중복 묶음 → 합치기
    await svc.create({
      ...emptyContact(),
      fn: "Lee Sunsin",
      emails: [],
      phones: [{ value: "+821033334444", type: "" }],
    });
    const groups = await svc.duplicates();
    expect(groups).toHaveLength(1);
    expect(groups[0]?.reasons).toEqual(["phone"]);
    const merged = await svc.mergeUids(groups[0]?.uids ?? []);
    expect((await svc.list()).length).toBe(3);
    expect(merged.phones).toHaveLength(1);

    // 폰에서 먼저 고친 연락처를 예전 버전으로 고치면 충돌
    const target = (await svc.list()).find((c) => c.fn === "강감찬");
    const objs = await client.listEtags(`${home}contacts/`);
    for (const o of objs) {
      const g = await client.get(o.url);
      if (g?.data.includes("강감찬") === true)
        await client.put(o.url, g.data.replace("FN:강감찬", "FN:강감찬 장군"), "text/vcard", {
          etag: g.etag,
        });
    }
    await expect(
      svc.update(target?.uid ?? "", { ...(target ?? emptyContact()), note: "x" }),
    ).rejects.toThrow("먼저 바뀌었습니다");

    await svc.remove(hong.uid);
    await svc.sync(true);
    expect((await svc.list()).some((c) => c.uid === hong.uid)).toBe(false);
  });
});
