import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@desk/ui/components/card";
import { ShieldAlertIcon } from "lucide-react";
import { AuthLayout } from "../auth/AuthLayout.tsx";

// 평문 HTTP로 IP나 도메인에 접속하면 브라우저가 보안 컨텍스트가 아니라서 crypto.randomUUID, 패스키, Service Worker 등이
// 없다. 앱을 띄우는 대신 이 안내만 보여 준다 (SPEC 6.4).

export function InsecureContextPage() {
  const origin = window.location.origin;
  return (
    <AuthLayout>
      <Card data-testid="insecure-context-page">
        <CardHeader>
          <CardTitle>HTTPS로 접속해야 합니다</CardTitle>
          <CardDescription>
            지금 주소(<span className="font-mono">{origin}</span>)는 암호화되지 않은 HTTP라서
            브라우저가 Desk Station에 필요한 기능을 막습니다.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm">
          <Alert variant="destructive">
            <ShieldAlertIcon />
            <AlertTitle>리버스 프록시로 HTTPS를 구성하세요</AlertTitle>
            <AlertDescription>
              Caddy, nginx, Traefik, Cloudflare Tunnel 같은 리버스 프록시 뒤에 두고 HTTPS 주소로
              접속하세요.
            </AlertDescription>
          </Alert>
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            <li>
              내장 Caddy: <span className="font-mono">COMPOSE_PROFILES=caddy</span>와{" "}
              <span className="font-mono">Caddyfile</span> 설정 (docs/agent-install.md 4.2)
            </li>
            <li>
              기존 리버스 프록시를 쓰면 <span className="font-mono">PUBLIC_ORIGIN</span>을 HTTPS
              주소로, <span className="font-mono">TRUST_PROXY=true</span>로 설정
            </li>
            <li>
              서버 본체에서는 <span className="font-mono">http://localhost</span>로 바로 접속할 수
              있습니다
            </li>
          </ul>
        </CardContent>
      </Card>
    </AuthLayout>
  );
}
