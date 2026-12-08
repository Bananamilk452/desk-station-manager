import { defineWebModule } from "@desk/module-sdk/web";
import { manifest } from "../manifest.ts";

export const webModule = defineWebModule({
  manifest,
  shareOptions: { "agent.chat": () => import("./ShareOptions.tsx") },
  entry: () => import("./AgentApp.tsx"),
  widgets: {
    "agent.status": () => import("./StatusWidget.tsx"),
  },
});
