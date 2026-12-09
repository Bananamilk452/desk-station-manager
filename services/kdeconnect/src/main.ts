import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { watchClipboard, xclipClipboard } from "./clipboard.ts";
import { connectSessionBus, KDE_SERVICE } from "./dbus.ts";
import { createKdeBridge } from "./kde.ts";
import { watchNetns } from "./netns.ts";
import { createBridgeServer } from "./server.ts";

// kdeconnect 컨테이너 진입점 (T8.3, ADR 040). `dbus-run-session -- node main.ts`로 뜬다.
// Xvfb(클립보드용 가상 X)와 kdeconnectd를 자식으로 띄워 지켜보고, D-Bus ↔ HTTP/WS 브리지를 연다.

const envSchema = z.object({
  HOST: z.string().default("0.0.0.0"),
  BRIDGE_PORT: z.coerce.number().int().min(1).max(65535).default(7690),
  KDECONNECT_TOKEN_FILE: z.string().min(1),
  FILES_ROOT: z.string().default("/data/files"),
  INBOX_DIR: z.string().default("/data/inbox"),
  DEVICE_NAME: z.string().trim().max(32).default(""),
  DISPLAY_NUM: z.coerce.number().int().min(1).max(999).default(99),
  DBUS_SESSION_BUS_ADDRESS: z.string().min(1),
});

function log(obj: Record<string, unknown>, msg: string) {
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), msg, ...obj })}\n`);
}

async function waitToken(file: string): Promise<string> {
  for (let i = 0; ; i++) {
    try {
      const t = (await readFile(file, "utf8")).trim();
      if (t.length >= 32) return t;
    } catch {
      // 아직 없다
    }
    if (i % 30 === 0) log({ file }, "waiting for gateway token");
    await sleep(1000);
  }
}

/** 자식 프로세스를 띄우고 죽으면 다시 띄운다 */
function supervise(name: string, cmd: string, args: string[], env: NodeJS.ProcessEnv) {
  let child: ChildProcess | null = null;
  let stopped = false;
  let restarts = 0;
  const start = () => {
    child = spawn(cmd, args, { env, stdio: ["ignore", "ignore", "pipe"] });
    child.stderr?.on("data", (b: Buffer) => {
      const line = b.toString("utf8").trim();
      // kdeconnectd 경고는 많다. 오류 줄만 남긴다 (내용에 시크릿은 없다)
      if (/critical|fatal|error/i.test(line))
        log({ proc: name, line: line.slice(0, 300) }, "child stderr");
    });
    child.on("exit", (code, signal) => {
      if (stopped) return;
      restarts++;
      log({ proc: name, code, signal, restarts }, "child exited, restarting");
      setTimeout(start, Math.min(30_000, 1000 * restarts)).unref();
    });
  };
  start();
  return {
    stop: () => {
      stopped = true;
      child?.kill("SIGTERM");
    },
  };
}

async function main() {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error(`환경변수 오류: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
    process.exit(1);
  }
  const env = parsed.data;
  const home = homedir();
  const token = await waitToken(env.KDECONNECT_TOKEN_FILE);

  // 받은 파일 위치: kdeconnectd 공유 플러그인은 XDG 다운로드 폴더에 쓴다 → inbox 볼륨 (gateway가 파일 볼륨으로 옮긴다)
  await mkdir(path.join(home, ".config"), { recursive: true });
  await mkdir(env.INBOX_DIR, { recursive: true });
  await writeFile(
    path.join(home, ".config", "user-dirs.dirs"),
    `XDG_DOWNLOAD_DIR="${env.INBOX_DIR}"\n`,
    { mode: 0o600 },
  );

  // root가 아니면 Xvfb가 소켓 폴더를 만들지 못한다 (/tmp는 tmpfs)
  await mkdir("/tmp/.X11-unix", { recursive: true, mode: 0o1777 }).catch(() => undefined);
  const display = `:${env.DISPLAY_NUM}`;
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    DISPLAY: display,
    QT_QPA_PLATFORM: "xcb",
    LANG: process.env["LANG"] ?? "C.UTF-8",
    HOME: home,
  };
  delete childEnv["KDECONNECT_TOKEN_FILE"];
  const xvfb = supervise(
    "Xvfb",
    "Xvfb",
    [display, "-nolisten", "tcp", "-screen", "0", "64x64x8"],
    childEnv,
  );
  await sleep(500);
  const daemon = supervise("kdeconnectd", "kdeconnectd", [], childEnv);

  const dbus = await connectSessionBus();
  for (let i = 0; !(await dbus.hasOwner(KDE_SERVICE).catch(() => false)); i++) {
    if (i % 20 === 0) log({}, "waiting for kdeconnectd on D-Bus");
    await sleep(500);
  }
  log({}, "kdeconnectd is up");

  const clipboard = xclipClipboard(childEnv);
  const kde = createKdeBridge({
    dbus,
    clipboard,
    filesRoot: env.FILES_ROOT,
    inboxDir: env.INBOX_DIR,
    vcardDir: path.join(home, ".local", "share", "kpeoplevcard"),
    log,
  });
  const watcher = watchClipboard(clipboard, (text) => kde.emitClipboard(text));
  kde.onClipboardWritten((text) => watcher.noteWritten(text));

  if (env.DEVICE_NAME !== "") await kde.setName(env.DEVICE_NAME).catch(() => undefined);
  // 이미 페어링된 기기도 허용 목록 밖 플러그인을 끈다
  const st = await kde.status();
  for (const d of st.devices) if (d.paired) await kde.enforcePlugins(d.id).catch(() => undefined);

  // 폰 IP가 나중에 닿게 되는 경우(폰이 tailnet에 다시 붙음)를 위해 등록한 주소가 있고 연결이 없으면 주기적으로 다시 찾는다
  const rediscover = setInterval(() => {
    void kde
      .status()
      .then(async (s) => {
        if (s.addresses.length > 0 && !s.devices.some((d) => d.reachable)) await kde.refresh();
      })
      .catch(() => undefined);
  }, 60_000);
  rediscover.unref();

  const { server } = createBridgeServer({ token, kde, log });
  server.listen(env.BRIDGE_PORT, env.HOST, () =>
    log({ port: env.BRIDGE_PORT }, "kdeconnect bridge listening"),
  );
  const stop = (code = 0) => {
    netns.stop();
    watcher.stop();
    kde.stop();
    daemon.stop();
    xvfb.stop();
    dbus.close();
    server.close(() => process.exit(code));
    setTimeout(() => process.exit(code), 3000).unref();
  };
  // tailscale이 다시 시작되면 옛 네트워크 네임스페이스에 고립된다. 끝내서 재시작 정책으로 다시 붙게 한다
  const netns = watchNetns({
    onOrphaned: () => {
      log({}, "network namespace lost (tailscale restarted?), exiting to rejoin");
      stop(1);
    },
  });
  process.once("SIGTERM", () => stop());
  process.once("SIGINT", () => stop());
}

main().catch((err: unknown) => {
  console.error("kdeconnect bridge failed to start", err instanceof Error ? err.message : err);
  process.exit(1);
});
