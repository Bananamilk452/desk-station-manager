import { defineWebModule } from "@desk/module-sdk/web";
import { manifest } from "../manifest.ts";

export const webModule = defineWebModule({
  manifest,
  entry: () => import("./KdeconnectApp.tsx"),
  widgets: {
    "kdeconnect.battery": () => import("./BatteryWidget.tsx"),
  },
});
