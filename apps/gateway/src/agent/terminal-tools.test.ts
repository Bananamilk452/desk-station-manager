import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { terminalSettingsSchema } from "@desk/shared";
import { beforeAll, describe, expect, it } from "vitest";
import type { TerminalClient, TerminalExecRequest } from "../terminal/client.ts";
import type { RunContext } from "./service.ts";
import {
  checkSkillScriptPath,
  collectSkillBundle,
  loadSkillCatalog,
  type SkillCatalog,
} from "./skills.ts";
import { terminalTools } from "./terminal-tools.ts";

// T7.7, T7.14 🔒: 터미널 도구는 destructive, 스킬 스크립트는 scripts/ 아래 등록된 파일만, 번들은 스킬 디렉터리 밖을 담지 않는다

let base: string;
let catalog: SkillCatalog;

async function w(rel: string, content: string) {
  await mkdir(path.dirname(path.join(base, rel)), { recursive: true });
  await writeFile(path.join(base, rel), content);
}

beforeAll(async () => {
  base = await mkdtemp(path.join(tmpdir(), "desk-skill-scripts-"));
  await w("skills/demo/SKILL.md", "---\nname: demo\ndescription: 데모\n---\n본문\n");
  await w("skills/demo/scripts/run.py", "print('hi')\n");
  await w("skills/demo/references/a.md", "참고");
  await w("secret.txt", "TOP SECRET");
  try {
    await symlink(path.join(base, "secret.txt"), path.join(base, "skills/demo/scripts/leak.py"));
    await symlink(path.join(base), path.join(base, "skills/demo/assets"), "junction");
  } catch {
    // 링크를 만들 수 없는 환경(Windows 권한)이면 링크 없이 확인한다
  }
  catalog = await loadSkillCatalog([{ kind: "user", id: "user", dir: path.join(base, "skills") }]);
});

const settings = terminalSettingsSchema.parse({});
const ctx: RunContext = {
  runId: "r1",
  settings: {} as RunContext["settings"],
  skills: [{ name: "demo", description: "데모" }],
  isTainted: () => false,
  markTainted: () => undefined,
};

function fakeClient(execs: TerminalExecRequest[]): TerminalClient {
  return {
    health: () => Promise.resolve(true),
    exec: (req) => {
      execs.push(req);
      return Promise.resolve({
        exitCode: 0,
        signal: null,
        stdout: "x".repeat(30_000),
        stderr: "",
        timedOut: false,
        truncated: false,
        durationMs: 1,
      });
    },
    openPty: () => {
      throw new Error("no");
    },
    openMcp: () => {
      throw new Error("no");
    },
  };
}

describe("스킬 스크립트 경로/번들 🔒", () => {
  it("scripts/ 아래 목록에 있는 파일만 허용한다", () => {
    const s = catalog.skills.find((x) => x.name === "demo");
    expect(s?.scripts).toContain("scripts/run.py");
    // 심볼릭 링크는 목록에 없다
    expect(s?.scripts).not.toContain("scripts/leak.py");
    expect(checkSkillScriptPath(s!, "scripts/run.py")).toBe("scripts/run.py");
    expect(checkSkillScriptPath(s!, "./scripts/run.py")).toBe("scripts/run.py");
    for (const bad of [
      "../secret.txt",
      "scripts/../SKILL.md",
      "/etc/passwd",
      "SKILL.md",
      "references/a.md",
      "scripts\\run.py",
      "scripts/leak.py",
      "scripts/none.py",
      "scripts",
    ])
      expect(() => checkSkillScriptPath(s!, bad)).toThrow(/./);
  });

  it("번들에는 스킬 디렉터리 안의 일반 파일만 담긴다 (링크 제외)", async () => {
    const s = catalog.skills.find((x) => x.name === "demo")!;
    const files = (await collectSkillBundle(s)).map((f) => f.path);
    expect(files.toSorted()).toEqual(["SKILL.md", "references/a.md", "scripts/run.py"]);
    expect(files.some((f) => f.includes("secret") || f.includes("leak"))).toBe(false);
  });
});

describe("에이전트 터미널 도구 🔒", () => {
  it("둘 다 destructive이고 결과는 untrusted다", () => {
    const tools = terminalTools({
      client: fakeClient([]),
      settings,
      catalog: () => Promise.resolve(catalog),
      ctx,
    });
    expect(tools.map((t) => [t.name, t.risk, t.untrusted])).toEqual([
      ["terminal_run", "destructive", true],
      ["run_skill_script", "destructive", true],
    ]);
  });

  it("설정에서 끄면 도구가 없다", () => {
    expect(
      terminalTools({
        client: fakeClient([]),
        settings: { ...settings, agentTools: false },
        catalog: () => Promise.resolve(catalog),
        ctx,
      }),
    ).toEqual([]);
  });

  it("terminal_run 미리보기는 명령을 그대로 보여 주고 출력은 잘라 돌려준다", async () => {
    const execs: TerminalExecRequest[] = [];
    const [run] = terminalTools({
      client: fakeClient(execs),
      settings,
      catalog: () => Promise.resolve(catalog),
      ctx,
    });
    const p = await run!.preview!(
      { command: "uname -a" },
      { signal: new AbortController().signal },
    );
    expect(p.diff).toBe("$ uname -a");
    const r = (await run!.execute(
      { command: "uname -a" },
      { signal: new AbortController().signal },
    )) as {
      stdout: string;
    };
    expect(execs[0]).toEqual({ kind: "shell", command: "uname -a", timeoutSec: 60 });
    expect(r.stdout.length).toBeLessThan(21_000);
  });

  it("run_skill_script: 미리보기에 스크립트 해시를 담고, 켜지지 않은 스킬/경로 탈출은 거부한다", async () => {
    const execs: TerminalExecRequest[] = [];
    const tools = terminalTools({
      client: fakeClient(execs),
      settings,
      catalog: () => Promise.resolve(catalog),
      ctx,
    });
    const script = tools.find((t) => t.name === "run_skill_script")!;
    const sig = { signal: new AbortController().signal };
    const p = await script.preview!({ skill: "demo", script: "scripts/run.py", args: ["a"] }, sig);
    expect(p.diff).toContain("print('hi')");
    expect(p.fields?.find((f) => f.label === "스크립트 SHA-256")?.value).toMatch(/^[0-9a-f]{64}$/);
    await script.execute({ skill: "demo", script: "scripts/run.py", args: ["a"] }, sig);
    const req = execs[0];
    expect(req).toMatchObject({ kind: "script", script: "scripts/run.py", args: ["a"] });
    const files = req?.kind === "script" ? req.files.map((f) => f.path).toSorted() : [];
    expect(files).toEqual(["SKILL.md", "references/a.md", "scripts/run.py"]);
    await expect(script.execute({ skill: "other", script: "scripts/run.py" }, sig)).rejects.toThrow(
      /켜진 스킬/,
    );
    await expect(script.execute({ skill: "demo", script: "../secret.txt" }, sig)).rejects.toThrow(
      /경로/,
    );
    await expect(script.execute({ skill: "demo", script: "SKILL.md" }, sig)).rejects.toThrow(
      /scripts/,
    );
  });
});
