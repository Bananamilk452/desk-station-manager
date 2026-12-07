import { useBackStep, useNarrow, type AppProps } from "@desk/module-sdk/web";
import { cn } from "@desk/ui/lib/utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  BellIcon,
  BlocksIcon,
  HistoryIcon,
  LaptopIcon,
  NetworkIcon,
  PaletteIcon,
  ScrollTextIcon,
  SearchIcon,
  Share2Icon,
  ShieldIcon,
  SmartphoneIcon,
  SparklesIcon,
} from "lucide-react";
import { useState, type ComponentType } from "react";
import "./rjsf.css";
import { AiSection } from "./sections/Ai.tsx";
import { AuditSection } from "./sections/Audit.tsx";
import { CaptureSection } from "./sections/Capture.tsx";
import { DavSection } from "./sections/Dav.tsx";
import { GeneralSection } from "./sections/General.tsx";
import { HistorySection } from "./sections/History.tsx";
import { ModulesSection } from "./sections/Modules.tsx";
import { NetworkDriveSection } from "./sections/NetworkDrive.tsx";
import { NotificationsSection } from "./sections/Notifications.tsx";
import { SearchSection } from "./sections/Search.tsx";
import { SecuritySection } from "./sections/Security.tsx";
import { SessionsSection } from "./sections/Sessions.tsx";

// 설정 앱 (T1.42): 일반, 모듈별 설정, 보안, 기기(세션), 네트워크 드라이브(T2.35), 알림, 감사 로그

const TABS: Array<{
  id: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  Section: ComponentType;
}> = [
  { id: "general", label: "일반", icon: PaletteIcon, Section: GeneralSection },
  { id: "modules", label: "앱 설정", icon: BlocksIcon, Section: ModulesSection },
  { id: "security", label: "보안", icon: ShieldIcon, Section: SecuritySection },
  { id: "sessions", label: "기기", icon: LaptopIcon, Section: SessionsSection },
  {
    id: "network-drive",
    label: "네트워크 드라이브",
    icon: NetworkIcon,
    Section: NetworkDriveSection,
  },
  { id: "dav", label: "캘린더·연락처 동기화", icon: SmartphoneIcon, Section: DavSection },
  { id: "capture", label: "빠른 메모·공유", icon: Share2Icon, Section: CaptureSection },
  { id: "notifications", label: "알림", icon: BellIcon, Section: NotificationsSection },
  { id: "search", label: "검색", icon: SearchIcon, Section: SearchSection },
  { id: "ai", label: "AI", icon: SparklesIcon, Section: AiSection },
  { id: "history", label: "파일 기록·공유", icon: HistoryIcon, Section: HistorySection },
  { id: "audit", label: "감사 로그", icon: ScrollTextIcon, Section: AuditSection },
];

// 앱 창마다 독립된 쿼리 캐시 (셸과 분리)
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

export default function SettingsApp({ params }: AppProps) {
  const [tab, setTab] = useState(params["tab"] ?? "general");
  // 좁은 화면 (T13.6): 메뉴 → 항목 한 화면씩. 딥링크(tab)로 열리면 항목부터
  const [rootRef, narrow] = useNarrow();
  const [open, setOpen] = useState(params["tab"] !== undefined);
  // 딥링크로 다시 열리면(params.tab 변경) 해당 탭으로 이동한다
  const [lastParam, setLastParam] = useState(params["tab"]);
  if (params["tab"] !== lastParam) {
    setLastParam(params["tab"]);
    if (params["tab"] !== undefined) {
      setTab(params["tab"]);
      setOpen(true);
    }
  }
  const current = TABS.find((t) => t.id === tab) ?? TABS[0];
  useBackStep(narrow && open, () => setOpen(false));
  const pane = !narrow ? "all" : open ? "section" : "menu";

  return (
    <QueryClientProvider client={queryClient}>
      <div
        ref={rootRef}
        className="flex h-full min-h-0"
        data-testid="settings-app"
        data-narrow={narrow}
        data-pane={pane}
      >
        <nav
          className={cn(
            "flex w-44 shrink-0 flex-col gap-0.5 border-r bg-sidebar p-2",
            narrow && "w-full overflow-y-auto border-r-0 [&>button]:min-h-11",
            narrow && pane !== "menu" && "hidden",
          )}
          aria-label="설정 메뉴"
        >
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTab(t.id);
                setOpen(true);
              }}
              className={cn(
                "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors",
                t.id === current?.id
                  ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                  : "text-sidebar-foreground hover:bg-sidebar-accent/60",
              )}
              aria-current={t.id === current?.id ? "page" : undefined}
            >
              <t.icon className="size-4 text-sidebar-primary" />
              {t.label}
            </button>
          ))}
        </nav>
        <div
          className={cn(
            "min-w-0 flex-1 overflow-auto p-5",
            narrow && "p-3",
            narrow && pane !== "section" && "hidden",
          )}
        >
          {current !== undefined && <current.Section />}
        </div>
      </div>
    </QueryClientProvider>
  );
}
