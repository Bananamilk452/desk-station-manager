import { defineServerModule } from "@desk/module-sdk/server";
import { manifest } from "../manifest.ts";

// AI 액션 실행기는 gateway 코어(`/api/ai-actions`, apps/gateway/src/ai)에 있다. 이 모듈은 설정만 선언한다 (ADR 045).
export const serverModule = defineServerModule({ manifest });
