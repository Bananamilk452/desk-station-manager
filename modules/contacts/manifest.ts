import { defineModule } from "@desk/module-sdk";
import { z } from "zod";

// contacts (SPEC 7.5): Radicale(CardDAV)이 원본. 폰은 DAVx⁵로 /dav와 양방향 동기화한다.
export const manifest = defineModule({
  id: "contacts",
  name: "연락처",
  version: "0.1.0",
  icon: "👥",
  description: "연락처를 보고 편집하고, vCard/CSV/Google/CardDAV에서 가져온다 (중복 병합)",
  app: {
    defaultSize: { w: 980, h: 660 },
    minSize: { w: 560, h: 420 },
    singleton: true,
    opens: ["vcf"],
    mobile: "full",
  },
  settings: {
    scope: "system",
    schema: z.object({
      defaultCountry: z
        .string()
        .regex(/^[A-Z]{2}$/, "ISO 국가 코드 두 글자 (예: KR)")
        .default("KR")
        .meta({
          title: "기본 국가",
          description: "국가 번호 없이 적은 전화번호를 해석할 때 쓴다 (예: KR, US, JP)",
        }),
    }),
  },
  actions: [
    {
      id: "contacts.open",
      title: "연락처 열기",
      keywords: ["contacts", "people", "연락처", "주소록"],
      run: { type: "open-app", appId: "contacts" },
    },
  ],
});
