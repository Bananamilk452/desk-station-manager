import { defineServerModule } from "@desk/module-sdk/server";
import { manifest } from "../manifest.ts";

export const serverModule = defineServerModule({ manifest });
