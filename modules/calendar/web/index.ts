import { defineWebModule } from "@desk/module-sdk/web";
import { manifest } from "../manifest.ts";

export const webModule = defineWebModule({
  manifest,
  entry: () => import("./CalendarApp.tsx"),
  widgets: {
    "calendar.today": () => import("./TodayWidget.tsx"),
  },
});
