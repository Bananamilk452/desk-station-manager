import { networkInterfaces } from "node:os";

// tailscale 네트워크 네임스페이스 감시 (이슈 #15). kdeconnect는 `network_mode: service:tailscale`로 tailscale의
// 네임스페이스에 들어간다. tailscale 컨테이너가 다시 시작되면 새 네임스페이스가 생기고, 이 프로세스는 인터페이스가 빠진
// 옛 네임스페이스(lo만 남음)에 남아 gateway가 브리지(:7690)에 닿지 못한다. 그 상태가 이어지면 프로세스를 끝내
// 컨테이너 재시작 정책으로 새 네임스페이스에 다시 붙게 한다.

/** lo 말고 다른 인터페이스(eth0, tailscale0)가 있는가 */
export function hasExternalInterface(
  list: () => Record<string, unknown> = networkInterfaces,
): boolean {
  return Object.keys(list()).some((name) => name !== "lo");
}

export function watchNetns(opts: {
  onOrphaned: () => void;
  /** 몇 번 연속으로 lo만 보이면 고립으로 보는가 */
  misses?: number;
  intervalMs?: number;
  check?: () => boolean;
}): { stop: () => void; tick: () => void } {
  const misses = opts.misses ?? 3;
  const check = opts.check ?? (() => hasExternalInterface());
  let count = 0;
  let fired = false;
  const tick = () => {
    if (fired) return;
    count = check() ? 0 : count + 1;
    if (count >= misses) {
      fired = true;
      opts.onOrphaned();
    }
  };
  const timer = setInterval(tick, opts.intervalMs ?? 10_000);
  timer.unref();
  return { stop: () => clearInterval(timer), tick };
}
