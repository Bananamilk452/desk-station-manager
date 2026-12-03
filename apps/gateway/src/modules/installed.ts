import { serverModule as accounts } from "@desk/module-accounts/server";
import { serverModule as agent } from "@desk/module-agent/server";
import { serverModule as calendar } from "@desk/module-calendar/server";
import { serverModule as contacts } from "@desk/module-contacts/server";
import type { ServerModule } from "@desk/module-sdk/server";
import { serverModule as demoClock } from "@desk/module-demo-clock/server";
import { serverModule as demoNotepad } from "@desk/module-demo-notepad/server";
import { serverModule as files } from "@desk/module-files/server";
import { serverModule as llmSettings } from "@desk/module-llm-settings/server";
import { serverModule as mail } from "@desk/module-mail/server";
import { serverModule as notes } from "@desk/module-notes/server";
import { serverModule as settings } from "@desk/module-settings/server";

/** gateway에 설치된 모듈. 웹 쪽 목록은 apps/web/src/modules/registry.ts */
export const installedModules: ServerModule[] = [
  settings,
  files,
  notes,
  accounts,
  calendar,
  contacts,
  mail,
  agent,
  llmSettings,
  demoClock,
  demoNotepad,
];
