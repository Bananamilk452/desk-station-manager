import { defineModule } from "@desk/module-sdk";

// 설정 앱 (T1.42). 백엔드는 gateway 코어 API(/api/settings, /api/auth, /api/notifications, /api/audit)를 쓴다.
export const manifest = defineModule({
  id: "settings",
  name: "설정",
  version: "1.0.0",
  icon: "⚙️",
  description: "모듈 설정, 보안, 세션, 알림, 감사 로그",
  app: {
    defaultSize: { w: 860, h: 600 },
    minSize: { w: 560, h: 400 },
    singleton: true,
    mobile: "full",
  },
  actions: [
    {
      id: "settings.security",
      title: "보안 설정 열기",
      keywords: ["passkey", "password", "패스키"],
      run: { type: "open-app", appId: "settings", params: { tab: "security" } },
    },
    {
      id: "settings.notifications",
      title: "알림 설정 열기",
      keywords: ["push", "푸시"],
      run: { type: "open-app", appId: "settings", params: { tab: "notifications" } },
    },
  ],
});
