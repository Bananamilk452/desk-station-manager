import { defineModule } from "@desk/module-sdk";

// accounts (SPEC 7.3): 메일/캘린더/연락처가 공유하는 외부 계정 연결.
// 토큰 저장/갱신/재동의 감지는 gateway 코어(`/api/accounts`)가 하고, 이 모듈은 화면과 알림 카테고리를 맡는다 (ADR 017).
export const manifest = defineModule({
  id: "accounts",
  name: "연결된 계정",
  version: "0.1.0",
  icon: "🔗",
  description: "Google, Microsoft, IMAP/SMTP, CalDAV/CardDAV, Mailgun 계정을 연결한다",
  app: {
    defaultSize: { w: 900, h: 640 },
    minSize: { w: 560, h: 420 },
    singleton: true,
    mobile: "full",
  },
  actions: [
    {
      id: "accounts.open",
      title: "연결된 계정 열기",
      keywords: ["accounts", "oauth", "google", "계정", "연결"],
      run: { type: "open-app", appId: "accounts" },
    },
  ],
  notifications: [
    {
      id: "accounts.reauth",
      name: "계정 다시 연결 필요",
      description: "토큰이 만료되거나 권한이 취소되어 다시 로그인해야 할 때",
      defaultChannel: "both",
      defaultEnabled: true,
      rateLimitPerMinute: 10,
    },
  ],
});
