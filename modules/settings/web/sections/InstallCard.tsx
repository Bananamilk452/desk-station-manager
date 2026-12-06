import { useHost, type PwaState } from "@desk/module-sdk/web";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@desk/ui/components/card";
import {
  CheckCircle2Icon,
  DownloadIcon,
  RefreshCwIcon,
  ShareIcon,
  XCircleIcon,
} from "lucide-react";
import { useSyncExternalStore } from "react";

// PWA 설치 안내 (T9.1, ADR 042): 브라우저별 설치 방법, 오프라인 셸 준비 여부, 새 버전 업데이트

function Row({ ok, label }: { ok: boolean; label: string }) {
  return (
    <li className="flex items-center gap-2 text-sm">
      {ok ? (
        <CheckCircle2Icon className="size-4 text-emerald-500" />
      ) : (
        <XCircleIcon className="size-4 text-muted-foreground" />
      )}
      {label}
    </li>
  );
}

export function InstallCard() {
  const host = useHost();
  const s = useSyncExternalStore(host.pwa.subscribe, host.pwa.state);
  const running = s.standalone || s.installed;

  const install = async () => {
    const r = await host.pwa.install();
    if (r === "accepted") host.toast({ title: "설치했습니다", severity: "success" });
  };

  return (
    <Card className="mb-4" data-testid="pwa-install">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          앱으로 설치
          {running && <Badge variant="secondary">설치됨</Badge>}
        </CardTitle>
        <CardDescription>
          홈 화면이나 작업 표시줄에 설치하면 별도 창으로 열리고, 연결이 끊겨도 화면이 열립니다.
          iPhone/iPad는 설치한 앱에서만 Push 알림을 받습니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <ul className="flex flex-col gap-1" data-testid="pwa-checks">
          <Row ok={s.secureContext} label="보안 컨텍스트 (HTTPS 또는 localhost)" />
          <Row ok={s.offlineReady} label="오프라인 앱 셸 준비됨 (Service Worker)" />
          <Row ok={running} label="설치한 앱으로 실행 중" />
        </ul>
        {s.updateReady && (
          <div className="flex items-center justify-between gap-3 rounded-md border border-primary/40 bg-accent p-3 text-sm">
            새 버전이 준비되었습니다.
            <Button size="sm" onClick={() => host.pwa.applyUpdate()}>
              <RefreshCwIcon />
              업데이트
            </Button>
          </div>
        )}
        {!running && <InstallHow state={s} onInstall={() => void install()} />}
      </CardContent>
    </Card>
  );
}

function InstallHow({ state: s, onInstall }: { state: PwaState; onInstall: () => void }) {
  if (!s.secureContext) {
    return (
      <p className="text-sm text-muted-foreground">
        HTTPS 공개 주소(또는 이 컴퓨터의 localhost)로 접속해야 설치할 수 있습니다.
      </p>
    );
  }
  if (s.canInstall) {
    return (
      <Button className="self-start" onClick={onInstall} data-testid="pwa-install-button">
        <DownloadIcon />
        Desk Station 설치
      </Button>
    );
  }
  if (s.ios) {
    return (
      <p className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
        Safari 아래쪽의 공유 버튼 <ShareIcon className="inline size-4" /> → <b>홈 화면에 추가</b>를
        누르세요 (iOS 16.4 이상).
      </p>
    );
  }
  return (
    <p className="text-sm text-muted-foreground">
      Chrome/Edge: 주소창 오른쪽의 설치 아이콘 또는 메뉴(⋮) → <b>앱 설치</b>. Android: 메뉴 →{" "}
      <b>홈 화면에 추가</b>. Safari(macOS): 파일 → <b>Dock에 추가</b>. Firefox 데스크톱은 설치를
      지원하지 않습니다.
    </p>
  );
}
