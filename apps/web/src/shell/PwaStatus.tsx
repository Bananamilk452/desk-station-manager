import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import { WifiOffIcon } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { applyUpdate, getPwaState, subscribePwa } from "../lib/pwa.ts";

function subscribeOnline(fn: () => void): () => void {
  window.addEventListener("online", fn);
  window.addEventListener("offline", fn);
  return () => {
    window.removeEventListener("online", fn);
    window.removeEventListener("offline", fn);
  };
}

export function useOnline(): boolean {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine);
}

/** 오프라인 배너 (T9.1): 캐시한 셸로 열렸거나 연결이 끊겼을 때 */
export function OfflineBanner() {
  const online = useOnline();
  if (online) return null;
  return (
    <Alert className="rounded-none border-x-0 border-t-0" data-testid="offline-banner">
      <WifiOffIcon />
      <AlertTitle>오프라인입니다</AlertTitle>
      <AlertDescription>
        서버에 연결할 수 없어 저장된 화면만 보입니다. 연결되면 알림과 데이터가 다시 들어옵니다.
      </AlertDescription>
    </Alert>
  );
}

/** 새 버전 안내 (T9.1): 새 Service Worker가 기다리면 토스트를 띄운다 */
export function useUpdateToast(): void {
  const updateReady = useSyncExternalStore(subscribePwa, () => getPwaState().updateReady);
  useEffect(() => {
    if (!updateReady) return;
    toast("새 버전이 있습니다", {
      id: "app-update",
      description: "새로고침하면 최신 버전으로 바뀝니다. 작성 중인 내용은 먼저 저장하세요.",
      duration: Number.POSITIVE_INFINITY,
      action: { label: "새로고침", onClick: () => applyUpdate() },
    });
  }, [updateReady]);
}
