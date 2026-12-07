import { defineWebModule } from "@desk/module-sdk/web";
import { manifest } from "../manifest.ts";

export const webModule = defineWebModule({
  manifest,
  shareOptions: { "tasks.task": () => import("./ShareOptions.tsx") },
  entry: () => import("./TasksApp.tsx"),
  widgets: {
    "tasks.today": () => import("./TodayWidget.tsx"),
  },
});
