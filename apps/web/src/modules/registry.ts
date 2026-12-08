import { webModule as accounts } from "@desk/module-accounts/web";
import { webModule as agent } from "@desk/module-agent/web";
import { webModule as automation } from "@desk/module-automation/web";
import { webModule as backup } from "@desk/module-backup/web";
import { webModule as calendar } from "@desk/module-calendar/web";
import { webModule as contacts } from "@desk/module-contacts/web";
import type { WebModule } from "@desk/module-sdk/web";
import { webModule as demoClock } from "@desk/module-demo-clock/web";
import { webModule as demoNotepad } from "@desk/module-demo-notepad/web";
import { webModule as files } from "@desk/module-files/web";
import { webModule as kdeconnect } from "@desk/module-kdeconnect/web";
import { webModule as llmSettings } from "@desk/module-llm-settings/web";
import { webModule as mail } from "@desk/module-mail/web";
import { webModule as monitor } from "@desk/module-monitor/web";
import { webModule as notes } from "@desk/module-notes/web";
import { webModule as settings } from "@desk/module-settings/web";
import { webModule as tasks } from "@desk/module-tasks/web";
import { webModule as terminal } from "@desk/module-terminal/web";

// 웹 쪽 모듈 레지스트리 (T1.35). 앱 코드는 app.entry로 창을 열 때 처음 로드한다 (React.lazy, T1.48).
// 서버의 GET /api/modules 목록과 합쳐서, 양쪽에 다 있는 모듈만 런처에 보인다.
export const webModules: WebModule[] = [
  files,
  notes,
  mail,
  tasks,
  calendar,
  contacts,
  agent,
  automation,
  terminal,
  monitor,
  backup,
  kdeconnect,
  accounts,
  llmSettings,
  settings,
  demoClock,
  demoNotepad,
];

export const webModuleMap = new Map(webModules.map((m) => [m.manifest.id, m]));
