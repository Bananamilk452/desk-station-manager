import { systemStatusSchema } from "@desk/shared";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@desk/ui/components/card";
import { Spinner } from "@desk/ui/components/spinner";
import { useEffect, useState } from "react";
import { AuthLayout } from "../auth/AuthLayout.tsx";

// 유지보수 모드 안내 (T14.8): 전체 복원 중에는 이 화면만 보인다. 서버가 다시 시작하는 동안 연결이 끊겨도 계속 기다리고,
// 복원이 끝나 정상 상태가 되면 로그인 화면으로 간다.

export function MaintenancePage() {
  const [message, setMessage] = useState("상태를 확인하는 중…");
  const [interrupted, setInterrupted] = useState(false);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const res = await fetch("/api/system/status", {
          credentials: "same-origin",
          cache: "no-store",
        });
        const s = systemStatusSchema.parse(await res.json());
        setOffline(false);
        if (s.maintenance === null) {
          window.location.assign(s.installed ? "/login" : "/setup");
          return;
        }
        setMessage(s.maintenance.message);
        setInterrupted(s.maintenance.reason === "restore_interrupted");
      } catch {
        // 다시 시작하는 중
        setOffline(true);
      }
      if (!stop) setTimeout(() => void tick(), 2000);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, []);

  return (
    <AuthLayout>
      <Card data-testid="maintenance-page">
        <CardHeader>
          <CardTitle>{interrupted ? "복원이 끝나지 않았습니다" : "백업에서 복원하는 중"}</CardTitle>
          <CardDescription>
            {interrupted
              ? "이전 복원이 중간에 멈췄습니다. 데이터가 일부만 바뀌었을 수 있어 잠가 두었습니다. 서버에서 CLI로 다시 복원하세요 (docs/backup.md)."
              : "복원이 끝나면 서버가 다시 시작하고 로그인 화면으로 이동합니다. 이 창을 닫아도 복원은 계속됩니다."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex items-center gap-3 text-sm">
          {!interrupted && <Spinner />}
          <span data-testid="maintenance-message">
            {offline ? "서버가 다시 시작하는 중…" : message}
          </span>
        </CardContent>
      </Card>
    </AuthLayout>
  );
}
