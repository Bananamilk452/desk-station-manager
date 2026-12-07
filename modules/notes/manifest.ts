import { defineModule } from "@desk/module-sdk";
import { z } from "zod";

// notes (SPEC 7.2): 파일 볼륨의 .md를 그대로 쓰는 옵시디언 호환 메모
export const manifest = defineModule({
  id: "notes",
  name: "메모",
  version: "0.1.0",
  icon: "📝",
  description: "파일 볼륨의 마크다운 볼트를 편집한다 (위키링크, 프론트매터, 백링크, 그래프)",
  app: {
    defaultSize: { w: 1040, h: 660 },
    minSize: { w: 560, h: 360 },
    opens: ["md", "markdown"],
    mobile: "full",
  },
  // 모듈 SDK v10: PWA 공유 타깃 (ADR 052)
  shareTargets: [
    {
      id: "notes.note",
      name: "메모",
      description: "새 메모로 만들거나 기존 메모 끝에 덧붙인다. 이미지는 첨부로 넣는다",
      accepts: {
        text: true,
        url: true,
        files: { accept: ["image/*"], maxBytes: 20 * 1024 * 1024, maxCount: 10 },
      },
    },
  ],
  settings: {
    scope: "system",
    schema: z.object({
      vaultPath: z
        .string()
        .max(1024)
        .regex(/^\/[^\\]*$/, "/로 시작하는 파일 볼륨 경로")
        .default("/Notes")
        .meta({
          title: "볼트 폴더",
          description: "파일 볼륨 안에서 메모로 쓸 폴더 (옵시디언 볼트)",
        }),
      attachmentsFolder: z
        .string()
        .max(255)
        .regex(/^[^/\\]+(\/[^/\\]+)*$/, "볼트 안의 상대 경로")
        .default("attachments")
        .meta({ title: "첨부 폴더", description: "붙여넣은 이미지를 저장할 볼트 안의 폴더" }),
    }),
  },
  actions: [
    {
      id: "notes.open",
      title: "메모 열기",
      keywords: ["notes", "memo", "obsidian", "메모"],
      run: { type: "open-app", appId: "notes" },
    },
  ],
});
