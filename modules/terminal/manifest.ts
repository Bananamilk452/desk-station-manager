import { defineModule } from "@desk/module-sdk";
import { terminalSettingsSchema } from "@desk/shared";

// terminal (SPEC 7.12, T7.1~T7.7, ADR 038). 세션/WS 프록시/에이전트 터미널 도구는 gateway 코어(`/api/terminal`)에 있다.
export const manifest = defineModule({
  id: "terminal",
  name: "터미널",
  version: "0.1.0",
  icon: "⌨️",
  description: "터미널 컨테이너(작업 환경) 셸. 열 때마다 본인 확인",
  app: { defaultSize: { w: 900, h: 560 }, minSize: { w: 420, h: 260 }, mobile: "full" },
  settings: { scope: "system", schema: terminalSettingsSchema },
  actions: [
    {
      id: "terminal.open",
      title: "터미널 열기",
      keywords: ["terminal", "shell", "bash", "console", "터미널", "셸", "콘솔"],
      run: { type: "open-app", appId: "terminal" },
    },
  ],
});
