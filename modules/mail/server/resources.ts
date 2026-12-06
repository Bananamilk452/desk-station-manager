import type { ResourceInfo, ResourceProviderDef } from "@desk/module-sdk/server";
import { formatAddress } from "../shared/types.ts";
import type { MailService } from "./service.ts";

// 메일 항목 제공자 (모듈 SDK v7, ADR 044). 할 일 링크 검증과 AI 액션 입력에 쓴다.
// 본문은 정화한 텍스트(텍스트 부분 또는 HTML을 글자만 남긴 것)이고 원격 이미지/스크립트는 들어가지 않는다.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TEXT = 60_000;

const fmt = (xs: Array<{ name: string; address: string }>) => xs.map(formatAddress).join(", ");

export function mailResources(svc: MailService): ResourceProviderDef[] {
  const describe = async (id: string): Promise<ResourceInfo | null> => {
    if (!UUID.test(id)) return null;
    const row = await svc.store.message(id);
    if (row === null) return null;
    const folder = await svc.store.folder(row.folderId);
    return {
      ref: { kind: "mail", id: row.id },
      title: row.subject || "(제목 없음)",
      uri: `/app/mail?message=${row.id}`,
      ...(folder === null
        ? {}
        : {
            scope: {
              type: "mail" as const,
              accountId: folder.accountId,
              folderPath: folder.path,
              delimiter: folder.delimiter,
            },
          }),
    };
  };
  return [
    {
      kind: "mail",
      describe,
      read: async (id) => {
        const info = await describe(id);
        if (info === null) return null;
        const { parsed } = await svc.parsed(id);
        const header = [
          `보낸 사람: ${fmt(parsed.from)}`,
          `받는 사람: ${fmt(parsed.to)}`,
          ...(parsed.cc.length > 0 ? [`참조: ${fmt(parsed.cc)}`] : []),
          ...(parsed.date === null ? [] : [`날짜: ${parsed.date.toISOString()}`]),
        ].join("\n");
        const body = parsed.text.length > MAX_TEXT ? parsed.text.slice(0, MAX_TEXT) : parsed.text;
        return { ...info, text: `${header}\n\n${body}` };
      },
    },
  ];
}
