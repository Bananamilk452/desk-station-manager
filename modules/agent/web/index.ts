import { defineWebModule } from "@desk/module-sdk/web";
import { manifest } from "../manifest.ts";

export const webModule = defineWebModule({
  manifest,
  entry: () => import("./AgentApp.tsx"),
  widgets: {
    "agent.status": () => import("./StatusWidget.tsx"),
  },
});
