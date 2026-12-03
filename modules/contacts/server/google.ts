import { AccountAuthError, type ModuleAccounts } from "@desk/module-sdk/server";
import { z } from "zod";
import type { ContactInput } from "../shared/types.ts";
import { displayName, emptyContact } from "./vcard.ts";

// Google People API 가져오기 (T3.31). 폰 연락처가 Google 계정에 동기화되어 있을 때 쓴다 (읽기 전용 scope).

const typedValue = z.object({
  value: z.string().max(500).optional(),
  type: z.string().max(40).optional(),
});

const personSchema = z.object({
  resourceName: z.string(),
  names: z
    .array(
      z.object({
        displayName: z.string().optional(),
        familyName: z.string().optional(),
        givenName: z.string().optional(),
        middleName: z.string().optional(),
        honorificPrefix: z.string().optional(),
        honorificSuffix: z.string().optional(),
      }),
    )
    .optional(),
  nicknames: z.array(z.object({ value: z.string().optional() })).optional(),
  emailAddresses: z.array(typedValue).optional(),
  phoneNumbers: z.array(typedValue.extend({ canonicalForm: z.string().optional() })).optional(),
  organizations: z
    .array(z.object({ name: z.string().optional(), title: z.string().optional() }))
    .optional(),
  addresses: z
    .array(
      z.object({
        type: z.string().optional(),
        streetAddress: z.string().optional(),
        city: z.string().optional(),
        region: z.string().optional(),
        postalCode: z.string().optional(),
        country: z.string().optional(),
        formattedValue: z.string().optional(),
      }),
    )
    .optional(),
  birthdays: z
    .array(
      z.object({
        date: z
          .object({ year: z.number().optional(), month: z.number(), day: z.number() })
          .optional(),
      }),
    )
    .optional(),
  biographies: z.array(z.object({ value: z.string().optional() })).optional(),
  urls: z.array(z.object({ value: z.string().optional() })).optional(),
});

const pageSchema = z.object({
  connections: z.array(z.unknown()).default([]),
  nextPageToken: z.string().optional(),
});

const FIELDS =
  "names,nicknames,emailAddresses,phoneNumbers,organizations,addresses,birthdays,biographies,urls";

function type(t: string | undefined): string {
  const v = (t ?? "").toLowerCase();
  if (v === "mobile") return "cell";
  return /^[a-z0-9-]{1,20}$/.test(v) ? v : "";
}

export function mapPerson(raw: unknown): ContactInput | null {
  const p = personSchema.safeParse(raw);
  if (!p.success) return null;
  const g = p.data;
  const c = emptyContact();
  const n = g.names?.[0];
  c.n = {
    family: n?.familyName ?? "",
    given: n?.givenName ?? "",
    additional: n?.middleName ?? "",
    prefix: n?.honorificPrefix ?? "",
    suffix: n?.honorificSuffix ?? "",
  };
  c.fn = n?.displayName ?? "";
  c.nickname = g.nicknames?.[0]?.value ?? "";
  c.org = g.organizations?.[0]?.name ?? "";
  c.title = g.organizations?.[0]?.title ?? "";
  c.emails = (g.emailAddresses ?? []).flatMap((e) =>
    e.value === undefined ? [] : [{ value: e.value, type: type(e.type) }],
  );
  c.phones = (g.phoneNumbers ?? []).flatMap((e) =>
    e.value === undefined ? [] : [{ value: e.value, type: type(e.type) }],
  );
  c.addresses = (g.addresses ?? []).map((a) => ({
    type: type(a.type),
    street: a.streetAddress ?? a.formattedValue ?? "",
    locality: a.city ?? "",
    region: a.region ?? "",
    postalCode: a.postalCode ?? "",
    country: a.country ?? "",
  }));
  const b = g.birthdays?.find((x) => x.date !== undefined)?.date;
  if (b !== undefined) {
    const mm = String(b.month).padStart(2, "0");
    const dd = String(b.day).padStart(2, "0");
    c.birthday = b.year === undefined ? `--${mm}-${dd}` : `${b.year}-${mm}-${dd}`;
  }
  c.note = g.biographies?.[0]?.value ?? "";
  c.urls = (g.urls ?? []).flatMap((u) => (u.value === undefined ? [] : [u.value]));
  if (c.fn === "") c.fn = displayName(c);
  if (c.fn === "" && c.emails.length === 0 && c.phones.length === 0) return null;
  return c;
}

export async function fetchGoogleContacts(
  accounts: ModuleAccounts,
  accountId: string,
  fetchFn: typeof fetch = fetch,
): Promise<ContactInput[]> {
  const base = accounts.endpoints().googlePeopleApi.replace(/\/$/, "");
  const out: ContactInput[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 50; page++) {
    const q = new URLSearchParams({
      personFields: FIELDS,
      pageSize: "1000",
      sortOrder: "LAST_MODIFIED_DESCENDING",
    });
    if (pageToken !== undefined) q.set("pageToken", pageToken);
    const token = await accounts.getAccessToken(accountId);
    const res = await fetchFn(`${base}/v1/people/me/connections?${q.toString()}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 401) {
      await accounts.reportAuthFailure(accountId, "Google People API가 토큰을 거절했습니다");
      throw new AccountAuthError(accountId, "Google 계정을 다시 연결해야 합니다");
    }
    if (res.status === 403)
      throw new Error(
        "연락처 권한(contacts.readonly)이 없습니다. 계정을 다시 연결할 때 연락처를 고르세요.",
      );
    if (!res.ok) throw new Error(`Google People API 응답 ${res.status}`);
    const body = pageSchema.parse(await res.json());
    for (const raw of body.connections) {
      const c = mapPerson(raw);
      if (c !== null) out.push(c);
    }
    pageToken = body.nextPageToken;
    if (pageToken === undefined) break;
  }
  return out;
}
