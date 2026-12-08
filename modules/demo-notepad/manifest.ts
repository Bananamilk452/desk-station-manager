import { defineModule } from "@desk/module-sdk";
import { z } from "zod";

// 창 동작 검증용 더미 모듈 2 (T1.36): 여러 창을 동시에 여는 앱 (singleton 아님). 서버 부분은 없다.
export const manifest = defineModule({
  id: "demo-notepad",
  name: "메모장 (데모)",
  version: "0.1.0",
  icon: "📝",
  description: "창을 여러 개 열 수 있는 데모 메모장",
  app: { defaultSize: { w: 480, h: 360 }, minSize: { w: 280, h: 200 }, mobile: "full" },
  settings: {
    scope: "device",
    schema: z.object({
      fontSize: z.number().int().min(10).max(32).default(14).meta({ title: "글자 크기(px)" }),
      monospace: z.boolean().default(false).meta({ title: "고정폭 글꼴" }),
    }),
  },
  actions: [
    {
      id: "demo-notepad.new",
      title: "새 메모",
      keywords: ["note", "memo"],
      run: { type: "open-app", appId: "demo-notepad" },
    },
  ],
});
