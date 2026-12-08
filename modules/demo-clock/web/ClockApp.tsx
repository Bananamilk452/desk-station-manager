import { apiRequest, useHost, type AppProps } from "@desk/module-sdk/web";
import { Button } from "@desk/ui/components/button";
import { BellRingIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { z } from "zod";

const timeSchema = z.object({ now: z.string() });

export default function ClockApp(_props: AppProps) {
  const host = useHost();
  const [offsetMs, setOffsetMs] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [sending, setSending] = useState(false);

  useEffect(() => {
    const started = Date.now();
    apiRequest("/api/modules/demo-clock/time", { schema: timeSchema })
      .then((r) => setOffsetMs(new Date(r.now).getTime() - (started + Date.now()) / 2))
      .catch(() => setOffsetMs(0));
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const server = new Date(now + offsetMs);

  const sendAlarm = async () => {
    setSending(true);
    try {
      await apiRequest("/api/modules/demo-clock/alarm", { method: "POST" });
    } catch (err) {
      host.toast({
        title: "알람 실패",
        body: err instanceof Error ? err.message : String(err),
        severity: "error",
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-4">
      <div
        className="font-mono text-5xl font-light text-primary tabular-nums"
        data-testid="clock-time"
      >
        {[server.getHours(), server.getMinutes(), server.getSeconds()]
          .map((n) => String(n).padStart(2, "0"))
          .join(":")}
      </div>
      <div className="text-center text-sm text-muted-foreground">
        {server.toLocaleDateString("ko-KR", { dateStyle: "full" })} · 서버 기준
      </div>
      <Button onClick={() => void sendAlarm()} disabled={sending}>
        <BellRingIcon />
        알람 알림 보내기
      </Button>
    </div>
  );
}
