import { serverModule as accounts } from "@desk/module-accounts/server";
import { serverModule as agent } from "@desk/module-agent/server";
import { serverModule as aiActions } from "@desk/module-ai-actions/server";
import { serverModule as automation } from "@desk/module-automation/server";
import { serverModule as backup } from "@desk/module-backup/server";
import { serverModule as calendar } from "@desk/module-calendar/server";
import { serverModule as contacts } from "@desk/module-contacts/server";
import type { ServerModule } from "@desk/module-sdk/server";
import { serverModule as demoClock } from "@desk/module-demo-clock/server";
import { serverModule as demoNotepad } from "@desk/module-demo-notepad/server";
import { serverModule as files } from "@desk/module-files/server";
import { serverModule as kdeconnect } from "@desk/module-kdeconnect/server";
import { serverModule as llmSettings } from "@desk/module-llm-settings/server";
import { serverModule as mail } from "@desk/module-mail/server";
import { serverModule as monitor } from "@desk/module-monitor/server";
import { serverModule as notes } from "@desk/module-notes/server";
import { serverModule as settings } from "@desk/module-settings/server";
import { serverModule as tasks } from "@desk/module-tasks/server";
import { serverModule as terminal } from "@desk/module-terminal/server";

/** gateway에 설치된 모듈. 웹 쪽 목록은 apps/web/src/modules/registry.ts */
export const installedModules: ServerModule[] = [
  settings,
  files,
  notes,
  accounts,
  calendar,
  contacts,
  mail,
  tasks,
  agent,
  aiActions,
  automation,
  backup,
  llmSettings,
  terminal,
  monitor,
  kdeconnect,
  demoClock,
  demoNotepad,
];
