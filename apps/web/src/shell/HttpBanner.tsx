import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import { ShieldAlertIcon } from "lucide-react";

/** HTTP 접속 시 기능 제한 배너 (T1.30, SPEC 6.4) */
export function HttpBanner() {
  if (window.isSecureContext) return null;
  return (
    <Alert
      variant="destructive"
      className="rounded-none border-x-0 border-t-0"
      data-testid="http-banner"
    >
      <ShieldAlertIcon />
      <AlertTitle>암호화되지 않은 HTTP 연결입니다</AlertTitle>
      <AlertDescription>
        패스키, Push 알림, 외부 계정 연동이 비활성화됩니다. HTTPS 공개 주소(자체 TLS, Caddy, 리버스
        프록시)로 접속하세요.
      </AlertDescription>
    </Alert>
  );
}
