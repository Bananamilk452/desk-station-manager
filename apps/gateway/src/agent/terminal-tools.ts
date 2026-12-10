import { createHash } from "node:crypto";
import type { TerminalSettings } from "@desk/shared";
import { z } from "zod";
import type { TerminalClient } from "../terminal/client.ts";
import type { RunContext } from "./service.ts";
import { checkSkillScriptPath, collectSkillBundle, type SkillCatalog } from "./skills.ts";
import type { AgentToolEntry } from "./tools.ts";

// 에이전트 터미널 도구 (T7.7, T7.14, ADR 038) 🔒
// - terminal_run: terminal 컨테이너에서 명령 한 줄 (bash -lc)
// - run_skill_script: 켜진 스킬의 scripts/ 파일 실행. 스킬 스크립트는 이 도구로만 실행된다
// 둘 다 destructive(승인 + 패스키 재인증)다. 승인 카드에 명령/스크립트 해시를 담아, 승인 뒤 내용이 바뀌면 실행되지 않는다.
// 출력은 외부 콘텐츠로 다룬다(untrusted).

const OUTPUT_FOR_MODEL = 20_000;

const runInput = z.object({
  command: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .describe("실행할 셸 명령 한 줄 (bash -lc, 홈 디렉터리에서)"),
  timeoutSec: z.number().int().min(1).max(600).default(60),
});

const scriptInput = z.object({
  skill: z.string().min(1).max(64).describe("스킬 이름 (시스템 프롬프트의 스킬 목록에 있는 것)"),
  script: z.string().min(1).max(512).describe("스킬 안의 스크립트 경로 (scripts/...)"),
  args: z.array(z.string().max(2000)).max(32).default([]).describe("인자 (셸 해석 없이 그대로)"),
  timeoutSec: z.number().int().min(1).max(600).default(120),
});

function clip(s: string): string {
  return s.length > OUTPUT_FOR_MODEL ? `${s.slice(0, OUTPUT_FOR_MODEL)}\n… (잘림)` : s;
}

function shown(r: {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  durationMs: number;
}) {
  return {
    exitCode: r.exitCode,
    ...(r.signal === null ? {} : { signal: r.signal }),
    timedOut: r.timedOut,
    durationMs: r.durationMs,
    stdout: clip(r.stdout),
    stderr: clip(r.stderr),
    ...(r.truncated ? { truncated: true } : {}),
  };
}

export function terminalTools(deps: {
  client: TerminalClient;
  settings: TerminalSettings;
  catalog: () => Promise<SkillCatalog>;
  ctx: RunContext;
}): AgentToolEntry[] {
  if (!deps.settings.enabled || !deps.settings.agentTools) return [];
  const entries: AgentToolEntry[] = [
    {
      name: "terminal_run",
      description:
        "사용자의 터미널 컨테이너(git/node/python 등이 있는 작업 환경)에서 셸 명령 한 줄을 실행하고 종료 코드와 출력을 돌려준다. 호출마다 사용자 승인과 본인 확인이 필요하다. " +
        "root/sudo/apt는 없다. 프로그램을 설치할 때는 pixi를 먼저 쓴다(`pixi global install <패키지>`, conda-forge, ~/.pixi/bin에 남는다). " +
        "pixi가 없으면 `curl -fsSL https://pixi.sh/install.sh | bash`로 설치한다. conda-forge에 없는 Node CLI만 `npm -g`를 쓴다",
      risk: "destructive",
      baseRisk: "destructive",
      untrusted: true,
      inputSchema: runInput,
      source: "terminal",
      moduleId: "terminal",
      preview: (raw) => {
        const input = runInput.parse(raw);
        return Promise.resolve({
          title: "터미널 명령 실행",
          summary: "터미널 컨테이너에서 아래 명령을 실행합니다 (홈 디렉터리, bash -lc).",
          diff: `$ ${input.command}`,
          fields: [{ label: "시간 제한", value: `${input.timeoutSec}초` }],
        });
      },
      execute: async (raw, ctx) => {
        const input = runInput.parse(raw);
        const r = await deps.client.exec(
          { kind: "shell", command: input.command, timeoutSec: input.timeoutSec },
          ctx.signal,
        );
        return shown(r);
      },
    },
  ];

  const allowed = new Set(deps.ctx.skills.map((s) => s.name));
  if (allowed.size === 0) return entries;
  const find = async (name: string) => {
    if (!allowed.has(name)) throw new Error(`켜진 스킬이 아닙니다: ${name}`);
    const s = (await deps.catalog()).skills.find((x) => x.name === name);
    if (s === undefined) throw new Error(`스킬을 찾을 수 없습니다: ${name}`);
    return s;
  };
  /** 스크립트 실행 준비: 경로 검사 + 번들 + 스크립트 해시 (미리보기와 실행이 같은 내용을 본다) */
  const prepare = async (raw: unknown) => {
    const input = scriptInput.parse(raw);
    const skill = await find(input.skill);
    const script = checkSkillScriptPath(skill, input.script);
    const bundle = await collectSkillBundle(skill);
    const file = bundle.find((f) => f.path === script);
    if (file === undefined) throw new Error(`스크립트 파일을 읽을 수 없습니다: ${script}`);
    const scriptHash = createHash("sha256").update(file.data).digest("hex");
    const bundleHash = createHash("sha256");
    for (const f of bundle) bundleHash.update(f.path).update("\0").update(f.data);
    return { input, skill, script, bundle, file, scriptHash, bundleHash: bundleHash.digest("hex") };
  };

  entries.push({
    name: "run_skill_script",
    description:
      "켜진 스킬의 scripts/ 파일을 터미널 컨테이너에서 실행한다 (.py → python3, .sh → bash, .js → node). 스킬 스크립트는 이 도구로만 실행할 수 있고 호출마다 승인과 본인 확인이 필요하다",
    risk: "destructive",
    baseRisk: "destructive",
    untrusted: true,
    inputSchema: scriptInput,
    source: "terminal",
    moduleId: "terminal",
    preview: async (raw) => {
      const p = await prepare(raw);
      const text = p.file.data.toString("utf8");
      const head = text.split("\n").slice(0, 40).join("\n");
      return {
        title: "스킬 스크립트 실행",
        summary: `스킬 '${p.skill.name}'(${p.skill.source.kind})의 ${p.script}를 터미널 컨테이너에서 실행합니다.`,
        diff: head.length < text.length ? `${head}\n…` : head,
        fields: [
          {
            label: "인자",
            value: p.input.args.length === 0 ? "(없음)" : JSON.stringify(p.input.args),
          },
          { label: "스크립트 SHA-256", value: p.scriptHash },
          { label: "스킬 전체 SHA-256", value: p.bundleHash },
          { label: "시간 제한", value: `${p.input.timeoutSec}초` },
        ],
      };
    },
    execute: async (raw, ctx) => {
      const p = await prepare(raw);
      const r = await deps.client.exec(
        {
          kind: "script",
          skill: p.skill.name,
          files: p.bundle.map((f) => ({ path: f.path, data: f.data.toString("base64") })),
          script: p.script,
          args: p.input.args,
          timeoutSec: p.input.timeoutSec,
        },
        ctx.signal,
      );
      return { skill: p.skill.name, script: p.script, ...shown(r) };
    },
  });
  return entries;
}
