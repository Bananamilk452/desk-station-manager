import { apiRequest } from "@desk/module-sdk/web";
import { notificationEventSchema, type NotificationItem } from "@desk/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { dispatchModuleEvent } from "../events.ts";

// SSE 알림 채널 (T1.53) + 탭 활성 상태 보고 (T1.57).
// 활성 탭이 하나라도 있으면 서버는 토스트만 보내고, 없으면 Push를 보낸다.

const readySchema = z.object({ connectionId: z.string() });

function isActive(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

export function useNotificationStream(opts: {
  onOpenLink: (link: string) => void;
  onLogout: () => void;
}) {
  const queryClient = useQueryClient();
  const { onOpenLink, onLogout } = opts;

  useEffect(() => {
    let connectionId: string | null = null;
    let lastReported: boolean | null = null;
    const es = new EventSource(`/api/notifications/stream?active=${isActive() ? "1" : "0"}`);

    const report = () => {
      const active = isActive();
      if (connectionId === null || active === lastReported) return;
      lastReported = active;
      void apiRequest("/api/notifications/presence", {
        method: "POST",
        body: { connectionId, active },
      }).catch(() => undefined);
    };

    es.addEventListener("ready", (e) => {
      const parsed = readySchema.safeParse(JSON.parse(String(e.data)));
      if (!parsed.success) return;
      connectionId = parsed.data.connectionId;
      lastReported = null;
      report();
    });
    es.addEventListener("notification", (e) => {
      const parsed = notificationEventSchema.safeParse(JSON.parse(String(e.data)));
      if (!parsed.success) return;
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
      if (parsed.data.toast) showToast(parsed.data.notification, onOpenLink);
    });
    es.addEventListener("module", (e) => {
      dispatchModuleEvent(JSON.parse(String(e.data)));
    });
    es.addEventListener("changed", () => {
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
    });
    es.addEventListener("logout", () => {
      es.close();
      onLogout();
    });

    const onMessage = (e: MessageEvent<unknown>) => {
      const data = e.data;
      if (
        typeof data === "object" &&
        data !== null &&
        "type" in data &&
        data.type === "open-link" &&
        "link" in data &&
        typeof data.link === "string"
      ) {
        onOpenLink(data.link);
      }
      if (
        typeof data === "object" &&
        data !== null &&
        "type" in data &&
        data.type === "push-received"
      ) {
        void queryClient.invalidateQueries({ queryKey: ["push"] });
      }
    };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    document.addEventListener("visibilitychange", report);
    window.addEventListener("focus", report);
    window.addEventListener("blur", report);
    return () => {
      es.close();
      navigator.serviceWorker?.removeEventListener("message", onMessage);
      document.removeEventListener("visibilitychange", report);
      window.removeEventListener("focus", report);
      window.removeEventListener("blur", report);
    };
  }, [queryClient, onOpenLink, onLogout]);
}

function showToast(n: NotificationItem, onOpenLink: (link: string) => void) {
  const title = n.count > 1 ? `${n.title} (${n.count})` : n.title;
  const options = {
    id: n.tag ?? n.id,
    ...(n.body === null ? {} : { description: n.body }),
    ...(n.link === null
      ? {}
      : { action: { label: "열기", onClick: () => onOpenLink(n.link ?? "/") } }),
  };
  if (n.severity === "error") toast.error(title, options);
  else if (n.severity === "warning") toast.warning(title, options);
  else if (n.severity === "success") toast.success(title, options);
  else toast.info(title, options);
}
