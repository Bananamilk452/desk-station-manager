import { smsAddressSchema, type KdeconnectSettings } from "@desk/shared";
import { z } from "zod";
import type { KdeconnectService } from "../kdeconnect/service.ts";
import type { AgentToolEntry } from "./tools.ts";

// 에이전트 도구 send_phone_file (T8.9, ADR 040), send_sms (ADR 041) 🔒
// 파일을 서버 밖(폰)으로 내보내므로 external(승인 + 본인 확인)이다. 승인 카드에 파일/크기/기기를 보여 주고,
// 경로 검증(파일 볼륨 하위, 심볼릭 링크 탈출 거부)은 gateway와 브리지가 각각 한다.

const input = z.object({
  path: z.string().min(1).max(4096).describe("보낼 파일의 파일 볼륨 경로 (예: /문서/보고서.pdf)"),
  device: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe("기기 이름 또는 ID. 연결된 페어링 기기가 하나면 생략"),
});

const smsInput = z.object({
  to: z.array(smsAddressSchema).min(1).max(10).describe("받는 사람 전화번호 (예: 010-1234-5678)"),
  text: z.string().min(1).max(2000).describe("보낼 문자 내용"),
  device: z.string().min(1).max(64).optional().describe("기기 이름 또는 ID. 하나면 생략"),
});

function size(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function kdeconnectTools(deps: {
  service: KdeconnectService;
  settings: KdeconnectSettings;
}): AgentToolEntry[] {
  if (!deps.service.configured || !deps.settings.agentTools) return [];
  const sms: AgentToolEntry[] = !deps.settings.sms
    ? []
    : [
        {
          name: "send_sms",
          description:
            "KDE Connect로 페어링한 폰에서 문자(SMS)를 보낸다. 되돌릴 수 없고 요금이 들 수 있어 호출마다 사용자 승인과 본인 확인이 필요하다",
          risk: "external",
          baseRisk: "external",
          untrusted: false,
          inputSchema: smsInput,
          source: "kdeconnect",
          moduleId: "kdeconnect",
          preview: async (raw) => {
            const i = smsInput.parse(raw);
            const d = await deps.service.smsDevice(i.device ?? null);
            return {
              title: "문자 보내기",
              summary: `${d.name}에서 아래 문자를 보냅니다. 보낸 문자는 되돌릴 수 없습니다.`,
              diff: i.text,
              fields: [
                { label: "받는 사람", value: i.to.join(", ") },
                { label: "기기", value: `${d.name} (${d.id})` },
                { label: "글자 수", value: String(i.text.length) },
              ],
            };
          },
          execute: async (raw) => {
            const i = smsInput.parse(raw);
            const d = await deps.service.smsDevice(i.device ?? null);
            const r = await deps.service.sendSms(d.id, i.to, i.text, null, "agent");
            return { sent: true, to: i.to, device: r.device };
          },
        },
      ];
  return [
    ...sms,
    {
      name: "send_phone_file",
      description:
        "파일 볼륨의 파일을 KDE Connect로 페어링한 폰에 보낸다. 서버 밖으로 파일을 내보내므로 호출마다 사용자 승인과 본인 확인이 필요하다",
      risk: "external",
      baseRisk: "external",
      untrusted: false,
      inputSchema: input,
      source: "kdeconnect",
      moduleId: "kdeconnect",
      preview: async (raw) => {
        const i = input.parse(raw);
        const d = await deps.service.describeShare(i.path, i.device ?? null);
        return {
          title: "폰으로 파일 보내기",
          summary: `${d.device.name}에 아래 파일을 보냅니다. 보낸 파일은 폰에 남습니다.`,
          fields: [
            { label: "파일", value: d.virtual },
            { label: "크기", value: size(d.size) },
            { label: "기기", value: `${d.device.name} (${d.device.id})` },
          ],
          links: [{ label: "파일 위치", uri: `/app/files?path=${encodeURIComponent(d.virtual)}` }],
        };
      },
      execute: async (raw) => {
        const i = input.parse(raw);
        const d = await deps.service.describeShare(i.path, i.device ?? null);
        const r = await deps.service.share(d.device.id, d.virtual, null, "agent");
        return { sent: true, file: d.virtual, size: r.size, device: r.device };
      },
    },
  ];
}
