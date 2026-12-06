import { defineWebModule } from "@desk/module-sdk/web";
import { manifest } from "../manifest.ts";

export const webModule = defineWebModule({
  manifest,
  entry: () => import("./TasksApp.tsx"),
  widgets: {
    "tasks.today": () => import("./TodayWidget.tsx"),
  },
});
