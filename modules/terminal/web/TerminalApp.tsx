import "@xterm/xterm/css/xterm.css";
import {
  apiRequest,
  ApiRequestError,
  useHost,
  type AppProps,
  type HostApi,
} from "@desk/module-sdk/web";
import { terminalServerMessageSchema, terminalStatusSchema } from "@desk/shared";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { ClipboardPasteIcon, CopyIcon, PlugIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

// 터미널 앱 (T7.5, T7.7). 열 때 본인 확인 → 1회용 티켓 → WS. xterm.js로 그린다.
// 복사/붙여넣기: Ctrl+Shift+C / Ctrl+Shift+V (또는 도구 막대 버튼).
// 스포트라이트 `!명령`은 params.run으로 들어오고, 같은 요청(rid)은 한 번만 실행한다 (창 배치 복원 시 다시 실행하지 않게).

type State = "idle" | "connecting" | "open" | "closed";

const ticketSchema = z.object({ ticket: z.string(), expiresAt: z.string() });
const USED_KEY = "desk.terminal.usedRuns";

function usedRuns(): string[] {
  try {
    return z
      .array(z.string())
      .catch([])
      .parse(JSON.parse(localStorage.getItem(USED_KEY) ?? "[]"));
  } catch {
    return [];
  }
}

/** 실제로 세션이 열렸을 때 표시한다 (창이 다시 만들어져도 명령이 사라지지 않게) */
function markRunUsed(rid: string) {
  localStorage.setItem(USED_KEY, JSON.stringify([...usedRuns(), rid].slice(-50)));
}

function takeRun(params: Record<string, string>): { run: string; rid: string } | null {
  const run = params["run"];
  const rid = params["rid"];
  if (run === undefined || run.trim() === "" || rid === undefined) return null;
  if (usedRuns().includes(rid)) return null;
  return { run, rid };
}

const THEME = {
  background: "#1d1722",
  foreground: "#f3e8ee",
  cursor: "#f6a6c8",
  selectionBackground: "#6b3d58",
  black: "#2a2230",
  red: "#ff7a90",
  green: "#9fdc9a",
  yellow: "#f3d27a",
  blue: "#8fb8ff",
  magenta: "#f6a6c8",
  cyan: "#8fe0e0",
  white: "#e9dfe5",
};

interface Ctl {
  term: Terminal | null;
  fit: FitAddon | null;
  sock: WebSocket | null;
  pendingRun: { run: string; rid: string } | null;
  setState: (s: State) => void;
  setMessage: (m: string | null | ((prev: string | null) => string | null)) => void;
}

function send(ctl: Ctl, m: unknown) {
  const ws = ctl.sock;
  if (ws !== null && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
}

async function copySelection(ctl: Ctl) {
  const sel = ctl.term?.getSelection() ?? "";
  if (sel !== "") await navigator.clipboard.writeText(sel).catch(() => undefined);
}

async function pasteClipboard(ctl: Ctl) {
  const text = await navigator.clipboard.readText().catch(() => "");
  if (text !== "") ctl.term?.paste(text);
}

async function connect(ctl: Ctl, host: HostApi) {
  const t = ctl.term;
  if (t === null) return;
  ctl.setState("connecting");
  ctl.setMessage(null);
  let ticket: string;
  let run: { run: string; rid: string } | null = null;
  try {
    const status = await apiRequest("/api/terminal/status", { schema: terminalStatusSchema });
    if (!status.configured)
      throw new Error("터미널 서비스가 구성되지 않았습니다 (compose terminal)");
    if (!status.enabled) throw new Error("터미널이 꺼져 있습니다 (설정 > 모듈 > 터미널)");
    // 기다리는 사이 창이 다시 만들어졌으면(재마운트) 새 쪽이 연결한다
    if (ctl.term !== t) return;
    run = ctl.pendingRun;
    ctl.pendingRun = null;
    const r = await host.withReauth(() =>
      apiRequest("/api/terminal/sessions", {
        method: "POST",
        body: { cols: t.cols, rows: t.rows, ...(run === null ? {} : { run: run.run }) },
        schema: ticketSchema,
      }),
    );
    ticket = r.ticket;
  } catch (err) {
    ctl.setState("closed");
    ctl.setMessage(
      err instanceof ApiRequestError || err instanceof Error ? err.message : String(err),
    );
    return;
  }
  // 기다리는 사이 창이 다시 만들어졌다 (명령은 새 쪽 연결에 넘긴다)
  if (ctl.term !== t) {
    ctl.pendingRun ??= run;
    return;
  }
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/api/terminal/ws?ticket=${ticket}`);
  ctl.sock = ws;
  const opened = run;
  ws.addEventListener("open", () => {
    if (opened !== null) markRunUsed(opened.rid);
    ctl.setState("open");
    t.focus();
    ctl.fit?.fit();
    send(ctl, { type: "resize", cols: t.cols, rows: t.rows });
  });
  ws.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data !== "string") return;
    let raw: unknown;
    try {
      raw = JSON.parse(e.data);
    } catch {
      return;
    }
    const m = terminalServerMessageSchema.safeParse(raw);
    if (!m.success) return;
    if (m.data.type === "output") t.write(m.data.data);
    else ctl.setMessage(m.data.reason ?? `셸이 종료됐습니다 (code ${m.data.code ?? "?"})`);
  });
  ws.addEventListener("close", () => {
    if (ctl.sock === ws) ctl.sock = null;
    ctl.setState("closed");
    ctl.setMessage((prev) => prev ?? "연결이 끊겼습니다");
  });
}

/** xterm을 만들어 붙이고 연결한다. 해제 함수를 돌려준다 */
function mountTerminal(ctl: Ctl, el: HTMLElement, host: HostApi, windowId: string): () => void {
  const t = new Terminal({
    fontFamily: '"JetBrains Mono", "D2Coding", ui-monospace, Menlo, Consolas, monospace',
    fontSize: 13,
    cursorBlink: true,
    scrollback: 5000,
    theme: THEME,
    allowProposedApi: false,
  });
  const f = new FitAddon();
  t.loadAddon(f);
  t.open(el);
  f.fit();
  ctl.term = t;
  ctl.fit = f;
  t.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown" || !e.ctrlKey || !e.shiftKey) return true;
    if (e.code === "KeyC") {
      void copySelection(ctl);
      return false;
    }
    if (e.code === "KeyV") {
      void pasteClipboard(ctl);
      return false;
    }
    return true;
  });
  const d1 = t.onData((data) => send(ctl, { type: "input", data }));
  const d2 = t.onResize(({ cols, rows }) => send(ctl, { type: "resize", cols, rows }));
  const ro = new ResizeObserver(() => {
    try {
      f.fit();
    } catch {
      // 창이 최소화되어 크기가 0일 때
    }
  });
  ro.observe(el);
  host.setWindowTitle(windowId, "터미널");
  void connect(ctl, host);
  return () => {
    ro.disconnect();
    d1.dispose();
    d2.dispose();
    ctl.sock?.close();
    ctl.sock = null;
    t.dispose();
    ctl.term = null;
  };
}

export default function TerminalApp({ windowId, params }: AppProps) {
  const host = useHost();
  const box = useRef<HTMLDivElement | null>(null);
  const [state, setState] = useState<State>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [ctl] = useState<Ctl>(() => ({
    term: null,
    fit: null,
    sock: null,
    pendingRun: takeRun(params),
    setState,
    setMessage,
  }));
  const copy = () => copySelection(ctl);
  const paste = () => pasteClipboard(ctl);

  useEffect(() => {
    const el = box.current;
    if (el === null) return undefined;
    return mountTerminal(ctl, el, host, windowId);
  }, [ctl, host, windowId]);

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-[#1d1722]"
      data-testid="terminal"
      data-state={state}
    >
      <div className="flex items-center gap-2 border-b border-white/10 bg-background px-3 py-1.5 text-xs">
        <Badge
          variant={state === "open" ? "secondary" : state === "closed" ? "destructive" : "outline"}
        >
          {state === "open"
            ? "연결됨"
            : state === "connecting"
              ? "연결 중"
              : state === "closed"
                ? "끊김"
                : "대기"}
        </Badge>
        {message !== null && (
          <span
            className="truncate text-muted-foreground"
            role="status"
            data-testid="terminal-message"
          >
            {message}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => void copy()} title="복사 (Ctrl+Shift+C)">
            <CopyIcon />
            복사
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void paste()}
            title="붙여넣기 (Ctrl+Shift+V)"
          >
            <ClipboardPasteIcon />
            붙여넣기
          </Button>
          {state === "closed" ? (
            <Button size="sm" onClick={() => void connect(ctl, host)}>
              <RotateCcwIcon />
              다시 연결
            </Button>
          ) : (
            <Button size="sm" variant="ghost" disabled>
              <PlugIcon />
              세션
            </Button>
          )}
        </div>
      </div>
      <div
        ref={box}
        className="min-h-0 flex-1 overflow-hidden p-1.5"
        data-testid="terminal-screen"
      />
    </div>
  );
}
