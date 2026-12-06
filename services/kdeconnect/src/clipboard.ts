import { spawn } from "node:child_process";

// X 클립보드 (Xvfb + xclip, ADR 040). kdeconnectd 클립보드 플러그인은 D-Bus로 내용을 주지 않고
// 시스템 클립보드(KSystemClipboard → X 선택 영역)만 본다. 그래서 브리지가 같은 X 디스플레이의 클립보드를 xclip으로 읽고 쓴다.
// 내용은 로그에 남기지 않는다.

export interface Clipboard {
  read: () => Promise<string | null>;
  write: (text: string) => Promise<void>;
}

const MAX = 1_000_000;

export function xclipClipboard(env: NodeJS.ProcessEnv): Clipboard {
  return {
    read: () =>
      new Promise((resolve) => {
        const p = spawn("xclip", ["-o", "-selection", "clipboard"], {
          env,
          stdio: ["ignore", "pipe", "ignore"],
        });
        const chunks: Buffer[] = [];
        let size = 0;
        const timer = setTimeout(() => p.kill("SIGKILL"), 2000);
        p.stdout.on("data", (c: Buffer) => {
          size += c.length;
          if (size <= MAX) chunks.push(c);
        });
        p.on("error", () => resolve(null));
        p.on("close", (code) => {
          clearTimeout(timer);
          // 선택 영역 주인이 없으면 xclip이 실패한다 → 빈 클립보드로 본다 (감시 기준값이 생기도록)
          resolve(code === 0 ? Buffer.concat(chunks).toString("utf8") : "");
        });
      }),
    write: (text) =>
      new Promise((resolve, reject) => {
        // xclip은 선택 영역을 계속 내주려고 백그라운드로 남는다. stdout/stderr를 잡지 않아야 기다림이 끝난다
        const p = spawn("xclip", ["-selection", "clipboard", "-i"], {
          env,
          stdio: ["pipe", "ignore", "ignore"],
        });
        p.on("error", reject);
        p.on("close", () => resolve());
        p.stdin.end(text);
      }),
  };
}

/**
 * 클립보드 변화를 감시한다. 브리지가 직접 넣은 값과 처음 값은 알리지 않는다 (폰에서 온 것만).
 */
export function watchClipboard(
  cb: Clipboard,
  onChange: (text: string) => void,
  intervalMs = 1500,
): { noteWritten: (text: string) => void; stop: () => void } {
  let last: string | null = null;
  let started = false;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const v = await cb.read();
      if (v === null) return;
      if (!started) {
        started = true;
        last = v;
        return;
      }
      if (v !== last) {
        last = v;
        if (v.trim() !== "") onChange(v);
      }
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  void tick();
  return {
    noteWritten: (text) => {
      last = text;
      started = true;
    },
    stop: () => clearInterval(timer),
  };
}
