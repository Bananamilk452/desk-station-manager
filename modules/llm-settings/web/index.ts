import { defineWebModule } from "@desk/module-sdk/web";
import { manifest } from "../manifest.ts";

export const webModule = defineWebModule({
  manifest,
  entry: () => import("./LlmSettingsApp.tsx"),
  widgets: {
    "llm-settings.cost": () => import("./CostWidget.tsx"),
  },
});
