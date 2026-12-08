import { defineWebModule } from "@desk/module-sdk/web";
import { manifest } from "../manifest.ts";

export const webModule = defineWebModule({
  manifest,
  shareOptions: { "notes.note": () => import("./ShareOptions.tsx") },
  entry: () => import("./NotesApp.tsx"),
});
