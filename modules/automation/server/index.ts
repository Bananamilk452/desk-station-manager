import { defineServerModule } from "@desk/module-sdk/server";
import { manifest } from "../manifest.ts";

// 자동화 실행기는 gateway 코어(`/api/automation`, apps/gateway/src/automation)에 있다 (ADR 050).
// 이 모듈은 설정, 알림 카테고리, 앱과 위젯만 선언한다.
export const serverModule = defineServerModule({ manifest });
