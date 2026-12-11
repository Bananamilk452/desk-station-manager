import { lookupItemSchema } from "@desk/module-contacts/shared/types";
import { ApiRequestError, apiRequest } from "@desk/module-sdk/web";
import { z } from "zod";
import {
  accountsResponseSchema,
  draftSchema,
  gmailImportResultSchema,
  identitiesResponseSchema,
  messageDetailSchema,
  messageListSchema,
  sendResultSchema,
  type ActionInput,
  type ComposeMode,
  type DraftPatch,
  type IdentityInput,
} from "../shared/types.ts";

const BASE = "/api/modules/mail";

export interface ListQuery {
  view?: "unified";
  folderId?: string;
  accountId?: string;
  q?: string;
  unread?: boolean;
}

function qs(q: ListQuery & { cursor?: string | null; limit?: number }): string {
  const p = new URLSearchParams();
  if (q.folderId !== undefined) p.set("folderId", q.folderId);
  else if (q.accountId !== undefined) p.set("accountId", q.accountId);
  else p.set("view", "unified");
  if (q.q !== undefined && q.q.trim() !== "") p.set("q", q.q.trim());
  if (q.unread === true) p.set("unread", "1");
  if (q.cursor !== undefined && q.cursor !== null) p.set("cursor", q.cursor);
  p.set("limit", String(q.limit ?? 60));
  return p.toString();
}

export const mailApi = {
  accounts: () => apiRequest(`${BASE}/accounts`, { schema: accountsResponseSchema }),
  sync: (accountId?: string) =>
    apiRequest(`${BASE}/sync`, {
      method: "POST",
      body: accountId === undefined ? {} : { accountId },
      schema: accountsResponseSchema.extend({ errors: z.array(z.string()) }),
    }),
  messages: (q: ListQuery, cursor: string | null) =>
    apiRequest(`${BASE}/messages?${qs({ ...q, cursor })}`, { schema: messageListSchema }),
  message: (id: string, remote: boolean) =>
    apiRequest(`${BASE}/messages/${id}${remote ? "?remote=1" : ""}`, {
      schema: messageDetailSchema,
    }),
  attachmentUrl: (id: string, index: number) => `${BASE}/messages/${id}/attachments/${index}`,
  act: (input: ActionInput) =>
    apiRequest(`${BASE}/messages/actions`, {
      method: "POST",
      body: input,
      schema: z.object({ changed: z.number() }),
    }),
  identities: () => apiRequest(`${BASE}/identities`, { schema: identitiesResponseSchema }),
  createIdentity: (input: IdentityInput) =>
    apiRequest(`${BASE}/identities`, {
      method: "POST",
      body: input,
      schema: z.object({ id: z.string() }),
    }),
  updateIdentity: (id: string, input: IdentityInput) =>
    apiRequest(`${BASE}/identities/${id}`, {
      method: "PATCH",
      body: input,
      schema: z.object({ id: z.string() }),
    }),
  deleteIdentity: (id: string) => apiRequest(`${BASE}/identities/${id}`, { method: "DELETE" }),
  importGmail: (accountId: string) =>
    apiRequest(`${BASE}/identities/import-gmail`, {
      method: "POST",
      body: { accountId },
      schema: gmailImportResultSchema,
    }),
  drafts: () => apiRequest(`${BASE}/drafts`, { schema: z.object({ items: z.array(draftSchema) }) }),
  draft: (id: string) => apiRequest(`${BASE}/drafts/${id}`, { schema: draftSchema }),
  createDraft: (mode: ComposeMode, sourceMessageId?: string) =>
    apiRequest(`${BASE}/drafts`, {
      method: "POST",
      body: { mode, ...(sourceMessageId === undefined ? {} : { sourceMessageId }) },
      schema: draftSchema,
    }),
  patchDraft: (id: string, patch: DraftPatch) =>
    apiRequest(`${BASE}/drafts/${id}`, { method: "PATCH", body: patch, schema: draftSchema }),
  deleteDraft: (id: string) => apiRequest(`${BASE}/drafts/${id}`, { method: "DELETE" }),
  attachFile: (id: string, path: string) =>
    apiRequest(`${BASE}/drafts/${id}/attachments/file`, {
      method: "POST",
      body: { path },
      schema: draftSchema,
    }),
  removeAttachment: (id: string, attId: string) =>
    apiRequest(`${BASE}/drafts/${id}/attachments/${attId}`, {
      method: "DELETE",
      schema: draftSchema,
    }),
  upload: async (id: string, file: File) => {
    let res: Response;
    try {
      res = await fetch(`${BASE}/drafts/${id}/attachments`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": file.type || "application/octet-stream",
          "x-file-name": encodeURIComponent(file.name),
        },
        body: file,
      });
    } catch {
      throw new ApiRequestError(0, "NETWORK", "서버에 연결할 수 없습니다");
    }
    const json: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = z.object({ error: z.object({ message: z.string() }) }).safeParse(json);
      throw new ApiRequestError(
        res.status,
        "INTERNAL",
        msg.success ? msg.data.error.message : "업로드 실패",
      );
    }
    return draftSchema.parse(json);
  },
  send: (id: string) =>
    apiRequest(`${BASE}/drafts/${id}/send`, {
      method: "POST",
      body: { confirm: true },
      schema: sendResultSchema,
    }),
  lookup: (q: string) =>
    apiRequest(`/api/modules/contacts/lookup?q=${encodeURIComponent(q)}&limit=8`, {
      schema: z.object({ items: z.array(lookupItemSchema) }),
    }).catch(() => ({ items: [] })),
};

/** 특수 폴더는 서버 이름(Sent, [Gmail]/Trash…) 대신 한국어 이름으로 보여 준다 */
const FOLDER_LABEL: Record<string, string> = {
  inbox: "받은편지함",
  sent: "보낸편지함",
  drafts: "임시보관함",
  trash: "휴지통",
  junk: "스팸",
  archive: "보관함",
};

export function folderLabel(f: { specialUse: string | null; name: string }): string {
  return FOLDER_LABEL[f.specialUse ?? ""] ?? f.name;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "알 수 없는 오류";
}

const p2 = (n: number) => String(n).padStart(2, "0");

/** 목록 날짜: 오늘이면 시각, 올해면 월/일, 아니면 연.월.일 */
export function shortDate(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (d.toDateString() === now.toDateString()) return `${p2(d.getHours())}:${p2(d.getMinutes())}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}월 ${d.getDate()}일`;
  return `${d.getFullYear()}.${p2(d.getMonth() + 1)}.${p2(d.getDate())}`;
}

export function longDate(iso: string): string {
  return new Intl.DateTimeFormat("ko-KR", { dateStyle: "full", timeStyle: "short" }).format(
    new Date(iso),
  );
}

export function senderName(list: Array<{ name: string; address: string }>): string {
  const a = list[0];
  if (a === undefined) return "(보낸 사람 없음)";
  return a.name || a.address;
}

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 정화한 본문을 iframe srcdoc 문서로 감싼다 (ADR 024). 셸 CSP를 물려받고, 안에서 한 번 더 좁힌다.
 * HTML 메일은 흰 바탕을 전제로 쓰이므로 다크 테마에서도 흰 바탕으로 보여 준다.
 */
export function srcdocOf(html: string): string {
  // Firefox는 about:srcdoc 안의 meta CSP에서 'self'를 부모 출처로 보지 않아 같은 출처의 이미지 프록시까지 막는다.
  // 출처를 명시해 두면 두 브라우저 모두 프록시 이미지만 허용한다.
  const origin = window.location.origin;
  const csp = `default-src 'none'; img-src 'self' ${origin} data:; style-src 'unsafe-inline'; font-src data:`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer"><style>
html,body{margin:0;padding:0}body{padding:16px 20px;font-family:Pretendard,system-ui,sans-serif;font-size:14px;line-height:1.6;color:#1f1a1d;background:#ffffff;word-wrap:break-word;overflow-wrap:anywhere}
img{max-width:100%;height:auto}img[data-desk-blocked]{display:inline-block;min-width:16px;min-height:16px;background:repeating-linear-gradient(45deg,#ccc2,#ccc2 4px,transparent 4px,transparent 8px)}
blockquote{margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex;color:inherit}a{color:#c2185b}pre{white-space:pre-wrap}table{max-width:100%}
</style></head><body>${html}</body></html>`;
}
