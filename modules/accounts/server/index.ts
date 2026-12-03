import { defineServerModule } from "@desk/module-sdk/server";
import { manifest } from "../manifest.ts";

// API는 gateway 코어의 /api/accounts에 있다 (ADR 017). 서버 모듈은 매니페스트(알림 카테고리)만 등록한다.
export const serverModule = defineServerModule({ manifest });
