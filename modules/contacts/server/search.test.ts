import { describe, expect, it } from "vitest";
import { contactInputSchema } from "../shared/types.ts";
import { contactToDoc } from "./search.ts";

// contacts 검색 문서 (T5.7)

describe("contactToDoc", () => {
  it("이름/회사/이메일/전화(입력, 숫자만, E.164)를 본문에 넣는다", () => {
    const doc = contactToDoc({
      ...contactInputSchema.parse({
        fn: "김민준",
        org: "데스크",
        title: "팀장",
        emails: [{ value: "minjun@example.com" }],
        phones: [{ value: "010-1234-5678" }],
      }),
      uid: "u/1",
      phonesE164: ["+821012345678"],
      updatedAt: "20261201T000000Z",
    });
    expect(doc.title).toBe("김민준");
    expect(doc.uri).toBe("/app/contacts?uid=u%2F1");
    for (const s of [
      "데스크 팀장",
      "minjun@example.com",
      "010-1234-5678",
      "01012345678",
      "+821012345678",
    ])
      expect(doc.body).toContain(s);
    expect(doc.meta).toEqual({
      email: "minjun@example.com",
      phone: "010-1234-5678",
      org: "데스크",
    });
    expect(() => new Date(doc.updatedAt).toISOString()).not.toThrow();
  });
});
