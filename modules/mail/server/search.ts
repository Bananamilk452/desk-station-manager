import { asc, gt, mailMessages } from "@desk/db/mail";
import type { IndexDocInput, SearchConnectorDef } from "@desk/module-sdk/server";
import { parseMessage } from "./parse.ts";
import type { MailStore, MessageRow } from "./store.ts";

// mail 검색 커넥터 (T5.7, ADR 027). 제목/주소/미리보기는 항상, 본문은 원문을 이미 받아 둔 메일만 넣는다
// (인덱서가 IMAP 서버에서 원문을 새로 받지는 않는다. 메일을 열면 원문이 저장되고 다시 색인된다).

const SCAN_BATCH = 500;
const MAX_BODY_CHARS = 50_000;

function addrText(list: Array<{ name: string; address: string }>): string {
  return list.map((a) => (a.name === "" ? a.address : `${a.name} <${a.address}>`)).join(", ");
}

export function mailConnector(store: MailStore): SearchConnectorDef {
  return {
    source: "mail",
    scan: async function* () {
      let after = "";
      for (;;) {
        const rows = await store.db
          .select({ id: mailMessages.id })
          .from(mailMessages)
          .where(after === "" ? undefined : gt(mailMessages.id, after))
          .orderBy(asc(mailMessages.id))
          .limit(SCAN_BATCH);
        if (rows.length === 0) return;
        yield rows.map((r) => r.id);
        after = rows.at(-1)?.id ?? after;
        if (rows.length < SCAN_BATCH) return;
      }
    },
    load: async (ids) => {
      const rows = await store.messages(ids);
      const folders = new Map((await store.folders()).map((f) => [f.id, f]));
      const out: IndexDocInput[] = [];
      for (const m of rows) out.push(await toDoc(store, m, folders.get(m.folderId)?.name ?? ""));
      return out;
    },
  };
}

async function bodyText(store: MailStore, m: MessageRow): Promise<string> {
  if (!m.stored) return m.snippet ?? "";
  const raw = await store.readRaw(m.accountId, m.id);
  if (raw === null) return m.snippet ?? "";
  try {
    return (await parseMessage(raw)).text.slice(0, MAX_BODY_CHARS);
  } catch {
    return m.snippet ?? "";
  }
}

async function toDoc(store: MailStore, m: MessageRow, folder: string): Promise<IndexDocInput> {
  const from = addrText(m.from);
  const to = addrText([...m.to, ...m.cc]);
  const text = await bodyText(store, m);
  return {
    externalId: m.id,
    uri: `/app/mail?message=${m.id}`,
    title: m.subject === "" ? "(제목 없음)" : m.subject,
    body: [from, to, text].filter((x) => x !== "").join("\n"),
    updatedAt: m.date.toISOString(),
    meta: {
      from: m.from[0] ?? null,
      date: m.date.toISOString(),
      folder,
      accountId: m.accountId,
      hasAttachments: m.hasAttachments,
    },
  };
}
