import { defineWebModule } from "@desk/module-sdk/web";
import { manifest } from "../manifest.ts";

export const webModule = defineWebModule({
  manifest,
  entry: () => import("./MailApp.tsx"),
  widgets: {
    "mail.unread": () => import("./UnreadWidget.tsx"),
  },
});
