import { apiRequest, type WidgetProps } from "@desk/module-sdk/web";
import { kdeconnectStatusSchema } from "@desk/shared";
import { useQuery } from "@tanstack/react-query";
import { BatteryChargingIcon, BatteryIcon, BatteryLowIcon } from "lucide-react";

// 대시보드 위젯 "폰 배터리" (T12.19)

export default function BatteryWidget({ visible, refreshMs, openLink }: WidgetProps) {
  const q = useQuery({
    queryKey: ["kdeconnect", "widget"],
    queryFn: () => apiRequest("/api/kdeconnect/status", { schema: kdeconnectStatusSchema }),
    refetchInterval: visible ? refreshMs : false,
  });
  const s = q.data;
  if (s === undefined) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;
  if (!s.configured)
    return <p className="text-sm text-muted-foreground">폰 연결이 구성되지 않았습니다</p>;
  const phones = s.devices.filter((d) => d.paired);
  if (phones.length === 0)
    return <p className="text-sm text-muted-foreground">페어링된 폰이 없습니다</p>;
  return (
    <ul className="flex h-full flex-col justify-center gap-1 text-sm">
      {phones.map((d) => {
        const b = d.battery;
        const Icon =
          b?.charging === true
            ? BatteryChargingIcon
            : (b?.charge ?? 100) <= 20
              ? BatteryLowIcon
              : BatteryIcon;
        return (
          <li key={d.id}>
            <button
              type="button"
              className="flex w-full items-center gap-2 text-left"
              onClick={() => openLink(`/app/kdeconnect?device=${encodeURIComponent(d.id)}`)}
            >
              <Icon
                className={
                  (b?.charge ?? 100) <= 20 && b?.charging !== true
                    ? "text-destructive"
                    : "text-primary"
                }
              />
              <span className="truncate">{d.name}</span>
              <span className="ml-auto text-lg font-semibold tabular-nums">
                {b === null ? (d.reachable ? "-" : "연결 끊김") : `${b.charge}%`}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
