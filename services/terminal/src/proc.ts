import type { ChildProcess } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";

// 자식 프로세스 공통: 프로세스 그룹 종료, 출력 상한, 메모리 감시 (Linux /proc)

/** detached로 띄운 자식의 프로세스 그룹 전체에 신호를 보낸다 (Windows 개발 환경은 자식만) */
export function killTree(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM"): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === "win32") child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch {
    // 이미 끝났다
  }
}

/** SIGTERM 뒤 graceMs 안에 안 끝나면 SIGKILL */
export function terminate(child: ChildProcess, graceMs = 3000): void {
  killTree(child, "SIGTERM");
  const t = setTimeout(() => killTree(child, "SIGKILL"), graceMs);
  t.unref();
  child.once("exit", () => clearTimeout(t));
}

/** 최대 max 바이트까지만 모으는 버퍼 */
export class CappedBuffer {
  private chunks: Buffer[] = [];
  private size = 0;
  private readonly max: number;
  truncated = false;
  constructor(max: number) {
    this.max = max;
  }
  push(b: Buffer): void {
    if (this.size >= this.max) {
      this.truncated = true;
      return;
    }
    const room = this.max - this.size;
    const part = b.length > room ? b.subarray(0, room) : b;
    if (part.length < b.length) this.truncated = true;
    this.chunks.push(part);
    this.size += part.length;
  }
  text(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

/** /proc/<pid>/stat에서 (pgrp, rss 페이지 수)를 읽는다. 괄호 안 프로세스 이름에 공백이 있을 수 있다 */
export function parseProcStat(text: string): { pgrp: number; rssPages: number } | null {
  const end = text.lastIndexOf(")");
  if (end < 0) return null;
  const f = text
    .slice(end + 2)
    .trim()
    .split(/\s+/);
  // f[0] = state(3번째 필드), pgrp = 5번째 → f[2], rss = 24번째 → f[21]
  const pgrp = Number(f[2]);
  const rss = Number(f[21]);
  if (!Number.isFinite(pgrp) || !Number.isFinite(rss)) return null;
  return { pgrp, rssPages: rss };
}

/** 프로세스 그룹의 RSS 합 (바이트). /proc가 없으면 null */
export async function groupRss(pgid: number): Promise<number | null> {
  let names: string[];
  try {
    names = await readdir("/proc");
  } catch {
    return null;
  }
  let pages = 0;
  for (const n of names) {
    if (!/^\d+$/.test(n)) continue;
    try {
      const st = parseProcStat(await readFile(`/proc/${n}/stat`, "utf8"));
      if (st !== null && st.pgrp === pgid) pages += st.rssPages;
    } catch {
      // 그 사이 끝난 프로세스
    }
  }
  return pages * 4096;
}

/** 메모리 상한을 넘으면 onExceeded를 부른다. 해제 함수를 돌려준다 */
export function watchMemory(
  child: ChildProcess,
  maxBytes: number,
  onExceeded: (rss: number) => void,
  intervalMs = 5000,
): () => void {
  if (process.platform !== "linux" || child.pid === undefined || maxBytes <= 0) return () => {};
  const pid = child.pid;
  let busy = false;
  const t = setInterval(() => {
    if (busy) return;
    busy = true;
    void groupRss(pid)
      .then((rss) => {
        if (rss !== null && rss > maxBytes) onExceeded(rss);
      })
      .finally(() => {
        busy = false;
      });
  }, intervalMs);
  t.unref();
  return () => clearInterval(t);
}
