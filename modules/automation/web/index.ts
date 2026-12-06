import { defineWebModule } from "@desk/module-sdk/web";
import { manifest } from "../manifest.ts";

export const webModule = defineWebModule({
  manifest,
  entry: () => import("./AutomationApp.tsx"),
  widgets: { "automation.recent": () => import("./RecentWidget.tsx") },
});
