import type { IndexDocInput, SearchConnectorDef } from "@desk/module-sdk/server";
import type { Contact } from "../shared/types.ts";
import type { ContactsService } from "./service.ts";
import { displayName } from "./vcard.ts";

// contacts 검색 커넥터 (T5.7, ADR 027). 이름/별명/회사/이메일/전화(입력 그대로 + 숫자만 + E.164)를 넣는다.

const BATCH = 500;

export function contactToDoc(c: Contact): IndexDocInput {
  const phones = c.phones.map((p) => p.value);
  const digits = phones.map((p) => p.replaceAll(/\D/g, "")).filter((d) => d.length >= 3);
  const e164 = c.phonesE164.filter((p): p is string => p !== null);
  const updated = Date.parse(c.updatedAt);
  return {
    externalId: c.uid,
    uri: `/app/contacts?uid=${encodeURIComponent(c.uid)}`,
    title: displayName(c),
    body: [
      c.nickname,
      [c.org, c.title].filter((x) => x !== "").join(" "),
      c.emails.map((e) => e.value).join(" "),
      [...new Set([...phones, ...digits, ...e164])].join(" "),
      c.note,
    ]
      .filter((x) => x !== "")
      .join("\n"),
    updatedAt: new Date(Number.isNaN(updated) ? 0 : updated).toISOString(),
    meta: {
      email: c.emails[0]?.value ?? null,
      phone: phones[0] ?? null,
      org: c.org === "" ? null : c.org,
    },
  };
}

export function contactsConnector(svc: ContactsService): SearchConnectorDef {
  return {
    source: "contact",
    scan: async function* () {
      const uids = (await svc.list()).map((c) => c.uid);
      for (let i = 0; i < uids.length; i += BATCH) yield uids.slice(i, i + BATCH);
    },
    load: async (ids) => {
      const wanted = new Set(ids);
      return (await svc.list()).filter((c) => wanted.has(c.uid)).map(contactToDoc);
    },
  };
}
