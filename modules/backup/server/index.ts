import { defineServerModule } from "@desk/module-sdk/server";
import { manifest } from "../manifest.ts";

// 백업 실행기는 gateway 코어(`/api/backup`, apps/gateway/src/backup)와 backup 컨테이너에 있다 (ADR 054).
// 이 모듈은 설정, 알림 카테고리, 앱만 선언한다.
export const serverModule = defineServerModule({ manifest });
