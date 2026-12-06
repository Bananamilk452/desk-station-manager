import { defineWebModule } from "@desk/module-sdk/web";
import { manifest } from "../manifest.ts";

// 앱 창은 없다. 메일/메모가 `@desk/module-ai-actions/web/AiActions`의 메뉴와 결과 화면을 쓴다.
export const webModule = defineWebModule({ manifest });
