import { defineServerModule } from "@desk/module-sdk/server";
import { manifest } from "../manifest.ts";

// 실행 루프는 gateway 코어(apps/gateway/src/agent)에 있다. 번들 스킬은 ../skills (gateway가 번들 소스로 읽는다).
export const serverModule = defineServerModule({ manifest });

export const BUNDLED_SKILLS_DIR = new URL("../skills", import.meta.url);
