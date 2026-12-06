import { apiRequest, ApiRequestError } from "@desk/module-sdk/web";
import { accountInfoSchema, kdeconnectStatusSchema } from "@desk/shared";
import { z } from "zod";
import {
  contactSchema,
  duplicateGroupSchema,
  importPreviewSchema,
  lookupItemSchema,
  type ContactInput,
} from "../shared/types.ts";

const BASE = "/api/modules/contacts";

export const contactsApi = {
  /** 폰 연결(KDE Connect)로 페어링된 기기 (T8.11). 서비스가 없으면 빈 목록 */
  phoneDevices: async () => {
    const s = await apiRequest("/api/kdeconnect/status", { schema: kdeconnectStatusSchema }).catch(
      () => null,
    );
    return (s?.devices ?? []).filter((d) => d.paired);
  },
  /** 폰 연락처를 vCard 묶음으로 받는다 (폰이 응답하지 않으면 마지막으로 받은 캐시, stale) */
  phoneContacts: (deviceId: string) =>
    apiRequest(`/api/kdeconnect/devices/${encodeURIComponent(deviceId)}/contacts`, {
      method: "POST",
      schema: z.object({ vcf: z.string(), count: z.number(), stale: z.boolean() }),
    }),
  list: () =>
    apiRequest(`${BASE}/contacts`, { schema: z.object({ items: z.array(contactSchema) }) }),
  sync: () =>
    apiRequest(`${BASE}/sync`, {
      method: "POST",
      schema: z.object({ items: z.array(contactSchema) }),
    }),
  create: (c: ContactInput) =>
    apiRequest(`${BASE}/contacts`, { method: "POST", body: c, schema: contactSchema }),
  update: (uid: string, c: ContactInput) =>
    apiRequest(`${BASE}/contacts/${encodeURIComponent(uid)}`, {
      method: "PUT",
      body: c,
      schema: contactSchema,
    }),
  remove: (uid: string) =>
    apiRequest(`${BASE}/contacts/${encodeURIComponent(uid)}`, { method: "DELETE" }),
  lookup: (q: string) =>
    apiRequest(`${BASE}/lookup?q=${encodeURIComponent(q)}`, {
      schema: z.object({ items: z.array(lookupItemSchema) }),
    }),
  preview: (
    body:
      | { format: "vcf" | "csv"; text: string }
      | { format: "google" | "carddav"; accountId: string },
  ) => apiRequest(`${BASE}/import/preview`, { method: "POST", body, schema: importPreviewSchema }),
  commit: (
    items: Array<{
      action: "create" | "merge" | "skip";
      contact: ContactInput;
      mergeUid: string | null;
    }>,
  ) =>
    apiRequest(`${BASE}/import/commit`, {
      method: "POST",
      body: { items },
      schema: z.object({
        created: z.number(),
        merged: z.number(),
        skipped: z.number(),
        failed: z.number(),
      }),
    }),
  duplicates: () =>
    apiRequest(`${BASE}/duplicates`, {
      schema: z.object({ groups: z.array(duplicateGroupSchema) }),
    }),
  merge: (uids: string[]) =>
    apiRequest(`${BASE}/merge`, { method: "POST", body: { uids }, schema: contactSchema }),
  accounts: async () => {
    const res = await apiRequest("/api/accounts", {
      schema: z.object({ items: z.array(accountInfoSchema) }),
    });
    return res.items.filter(
      (a) => a.services.includes("contacts") && (a.kind === "google" || a.kind === "dav"),
    );
  },
  readFile: async (path: string): Promise<string> => {
    const res = await fetch(`/api/modules/files/raw?path=${encodeURIComponent(path)}`, {
      credentials: "same-origin",
    });
    if (!res.ok) throw new Error(`파일을 읽지 못했습니다 (${res.status})`);
    return res.text();
  },
};

export function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

export function emptyInput(): ContactInput {
  return {
    fn: "",
    n: { family: "", given: "", additional: "", prefix: "", suffix: "" },
    nickname: "",
    org: "",
    title: "",
    emails: [],
    phones: [],
    addresses: [],
    birthday: null,
    note: "",
    urls: [],
  };
}

export function nameOf(c: Pick<ContactInput, "fn" | "n" | "org" | "emails" | "phones">): string {
  if (c.fn.trim() !== "") return c.fn.trim();
  const { family, given } = c.n;
  if (family !== "" || given !== "")
    return /[\uac00-\ud7a3]/.test(family + given)
      ? `${family}${given}`
      : `${given} ${family}`.trim();
  return c.org || c.emails[0]?.value || c.phones[0]?.value || "(이름 없음)";
}

/** 첫 글자 (한글은 초성) — 목록 묶음과 아바타 */
export function initialOf(name: string): string {
  const ch = name.trim().charAt(0);
  const code = ch.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) {
    const CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
    return CHO.charAt(Math.floor((code - 0xac00) / 588));
  }
  return /[a-z]/i.test(ch) ? ch.toUpperCase() : "#";
}
