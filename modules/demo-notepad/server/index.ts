import { defineServerModule } from "@desk/module-sdk/server";
import { manifest } from "../manifest.ts";

// 라우트는 없고 매니페스트(설정 스키마)만 등록한다.
export const serverModule = defineServerModule({ manifest });
