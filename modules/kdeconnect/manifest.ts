import { defineModule } from "@desk/module-sdk";
import { kdeconnectSettingsSchema } from "@desk/shared";

// kdeconnect (SPEC 7.13, T8.1~T8.11, ADR 040). 브리지 연결/알림 미러링/받은 파일/에이전트 도구는 gateway 코어(`/api/kdeconnect`)에 있다.
export const manifest = defineModule({
  id: "kdeconnect",
  name: "폰 연결",
  version: "0.1.0",
  icon: "📱",
  description: "KDE Connect로 폰 알림·배터리·파일·클립보드·연락처를 주고받는다 (Tailscale 경유)",
  app: {
    defaultSize: { w: 940, h: 640 },
    minSize: { w: 520, h: 360 },
    singleton: true,
    mobile: "full",
  },
  settings: { scope: "system", schema: kdeconnectSettingsSchema },
  widgets: [
    {
      id: "kdeconnect.battery",
      name: "폰 배터리",
      size: { w: 3, h: 2, minW: 2, minH: 2 },
      refreshSec: 60,
      link: "/app/kdeconnect",
    },
  ],
  actions: [
    {
      id: "kdeconnect.open",
      title: "폰 연결 열기",
      keywords: ["phone", "kde connect", "kdeconnect", "폰", "휴대폰", "핸드폰"],
      run: { type: "open-app", appId: "kdeconnect" },
    },
  ],
  notifications: [
    {
      id: "kdeconnect.phone",
      name: "폰 알림",
      description: "페어링한 폰에 뜬 알림을 함께 보여 준다",
      defaultChannel: "auto",
      defaultEnabled: true,
      rateLimitPerMinute: 30,
    },
    {
      id: "kdeconnect.pairing",
      name: "폰 페어링 요청",
      defaultChannel: "both",
      defaultEnabled: true,
    },
    {
      id: "kdeconnect.file",
      name: "폰에서 받은 파일",
      defaultChannel: "auto",
      defaultEnabled: true,
    },
  ],
});
