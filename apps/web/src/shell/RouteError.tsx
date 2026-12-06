import { ApiRequestError } from "@desk/module-sdk/web";
import { useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { useEffect } from "react";

// 화면을 열기 전 상태 확인(/api/system/status, /api/auth/me)이 실패했을 때 (T9.1).
// Service Worker가 캐시한 셸로 오프라인에서 열리면 여기로 온다. 연결이 돌아오면 자동으로 다시 시도한다.
// 첫 화면 번들에 들어가므로 UI 컴포넌트 없이 가볍게 만든다.

export function RouteError({ error }: ErrorComponentProps) {
  const router = useRouter();
  const offline =
    !navigator.onLine || (error instanceof ApiRequestError && error.code === "NETWORK");

  useEffect(() => {
    const retry = () => void router.invalidate();
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [router]);

  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-3 bg-gradient-to-br from-desktop-from via-desktop-via to-desktop-to p-6 text-center text-foreground"
      data-testid={offline ? "offline-screen" : "route-error"}
      role="alert"
    >
      <img src="/icons/icon-192.png" alt="" className="size-16" />
      <h1 className="text-lg font-semibold">
        {offline ? "오프라인입니다" : "화면을 열지 못했습니다"}
      </h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        {offline
          ? "서버에 연결할 수 없습니다. 연결되면 자동으로 다시 시도합니다."
          : error instanceof Error
            ? error.message
            : "알 수 없는 오류"}
      </p>
      <button
        type="button"
        className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
        onClick={() => void router.invalidate()}
      >
        다시 시도
      </button>
    </div>
  );
}
