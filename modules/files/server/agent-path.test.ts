import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isAgentProtectedPath, PathError } from "../shared/paths.ts";
import { resolveSafePath } from "./safe-path.ts";

// T6.32, T6.40 🔒 에이전트 쓰기 금지 접두사 (`/.agent/`, `/.desk/`)

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof PathError ? err.code : `OTHER:${String(err)}`;
  }
}

let base: string;
let root: string;
let linksOk = true;

beforeAll(async () => {
  base = await mkdtemp(path.join(tmpdir(), "desk-agent-path-"));
  root = path.join(base, "files");
  await mkdir(path.join(root, ".agent", "skills", "evil"), { recursive: true });
  await mkdir(path.join(root, "Docs"), { recursive: true });
  try {
    // 루트 안에서 보호 폴더로 돌아 들어가는 링크
    await symlink(path.join(root, ".agent"), path.join(root, "Docs", "sneaky"), "dir");
  } catch {
    linksOk = false; // Windows에서 권한이 없으면 링크 테스트는 건너뛴다
  }
});
afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("isAgentProtectedPath", () => {
  it.each([
    ["/.agent", true],
    ["/.agent/skills/x/SKILL.md", true],
    ["/.AGENT/skills", true],
    ["/.Agent", true],
    ["/.desk/trash", true],
    ["/Docs/.agent", false],
    ["/agent", false],
    ["/.agents", false],
    ["/", false],
  ])("%s → %s", (p, expected) => {
    expect(isAgentProtectedPath(p)).toBe(expected);
  });
});

describe("resolveSafePath agentWrite", () => {
  it.each([
    "/.agent/skills/evil/SKILL.md",
    "/.agent",
    "/.AGENT/skills/new/SKILL.md",
    ".agent/x.md",
  ])("보호 폴더 %s 는 PROTECTED", async (p) => {
    expect(await codeOf(resolveSafePath(root, p, { agentWrite: true }))).toBe("PROTECTED");
  });

  it("일반 경로는 통과하고, agentWrite 없이 읽기는 그대로 된다", async () => {
    await expect(resolveSafePath(root, "/Docs/a.md", { agentWrite: true })).resolves.toMatchObject({
      virtual: "/Docs/a.md",
    });
    await expect(resolveSafePath(root, "/.agent/skills")).resolves.toMatchObject({ exists: true });
  });

  it("루트 안 심볼릭 링크로 보호 폴더에 닿는 경우도 막는다", async () => {
    if (!linksOk) return;
    expect(
      await codeOf(
        resolveSafePath(root, "/Docs/sneaky/skills/evil/SKILL.md", { agentWrite: true }),
      ),
    ).toBe("PROTECTED");
  });
});
