import { defineWebModule } from "@desk/module-sdk/web";
import { manifest } from "../manifest.ts";

export const webModule = defineWebModule({
  manifest,
  shareOptions: { "files.save": () => import("./ShareOptions.tsx") },
  entry: () => import("./FilesApp.tsx"),
});
