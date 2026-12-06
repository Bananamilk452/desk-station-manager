import { defineWebModule } from "@desk/module-sdk/web";
import { manifest } from "../manifest.ts";

export const webModule = defineWebModule({
  manifest,
  entry: () => import("./MonitorApp.tsx"),
  widgets: {
    "monitor.system": () => import("./SystemWidget.tsx"),
    "monitor.backup": () => import("./BackupWidget.tsx"),
  },
});
