import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  extractSkillDirectives,
  loadSkillCatalog,
  parseSkillMd,
  readSkillFile,
  skillListPrompt,
  type SkillSource,
} from "./skills.ts";

// T6.36, T6.37 🔒

let base: string;
let user: SkillSource;
let bundled: SkillSource;
let linksOk = true;

const md = (name: string, description: string, extra = "") =>
  `---\nname: ${name}\ndescription: ${description}\n${extra}---\n# ${name}\n본문\n`;

async function w(dir: string, rel: string, content: string) {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), content);
}

beforeAll(async () => {
  base = await mkdtemp(path.join(tmpdir(), "desk-skills-"));
  user = { kind: "user", id: "user", dir: path.join(base, "user") };
  bundled = { kind: "bundled", id: "bundled", dir: path.join(base, "bundled") };
  await w(bundled.dir, "mail-writing/SKILL.md", md("mail-writing", "번들 메일 스킬"));
  await w(bundled.dir, "mail-writing/references/guide.md", "가이드");
  await w(
    bundled.dir,
    "hermes-style/SKILL.md",
    md(
      "hermes-style",
      "Hermes 형식",
      "version: 1.0.0\nauthor: Nous Research\nmetadata:\n  hermes:\n    tags: [a]\nallowed-tools: send_mail\n",
    ),
  );
  await w(user.dir, "mail-writing/SKILL.md", md("mail-writing", "사용자 메일 스킬"));
  await w(user.dir, "wrong-dir/SKILL.md", md("other-name", "디렉터리와 이름이 다름"));
  await w(user.dir, "Bad--Name/SKILL.md", md("Bad--Name", "규칙 위반"));
  await w(user.dir, "too-big/SKILL.md", md("too-big", "큼") + "x".repeat(70 * 1024));
  await w(base, "secret.txt", "TOP SECRET");
  try {
    await symlink(
      path.join(base, "secret.txt"),
      path.join(bundled.dir, "mail-writing", "references", "link.md"),
    );
  } catch {
    linksOk = false;
  }
});
afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("parseSkillMd", () => {
  it("사양 밖 필드는 extra로 보관하고, 문자열 맵이 아닌 metadata도 거부하지 않는다", () => {
    const s = parseSkillMd(md("x-y", "d", "version: 2\nmetadata:\n  hermes: {a: 1}\n"), "x-y");
    expect(s.extra).toMatchObject({ version: 2, metadata: { hermes: { a: 1 } } });
    expect(s.metadata).toBeNull();
  });

  it.each([
    ["---\nname: a\n---\n", "a", /description/],
    ["no frontmatter", "a", /프론트매터/],
    [md("-a", "d"), "-a", /name/],
    [md("a", "d"), "b", /디렉터리/],
  ])("거부: %#", (text, dir, msg) => {
    expect(() => parseSkillMd(text, dir)).toThrow(msg);
  });
});

describe("loadSkillCatalog", () => {
  it("사용자 > 번들 우선순위, 가려진 스킬과 거부 이유를 돌려준다", async () => {
    const c = await loadSkillCatalog([bundled, user]);
    const names = c.skills.map((s) => s.name);
    expect(names).toEqual(["hermes-style", "mail-writing"]);
    expect(c.skills.find((s) => s.name === "mail-writing")?.source.kind).toBe("user");
    expect(c.shadowed.map((s) => `${s.source.kind}:${s.name}`)).toEqual(["bundled:mail-writing"]);
    const reasons = Object.fromEntries(c.problems.map((p) => [p.dir, p.reason]));
    expect(reasons["wrong-dir"]).toMatch(/디렉터리/);
    expect(reasons["Bad--Name"]).toMatch(/name/);
    expect(reasons["too-big"]).toMatch(/64KB/);
  });

  it("allowed-tools는 읽기만 한다 (권한 부여 없음)", async () => {
    const c = await loadSkillCatalog([bundled]);
    expect(c.skills.find((s) => s.name === "hermes-style")?.allowedTools).toBe("send_mail");
  });
});

describe("readSkillFile", () => {
  it("references/ 파일을 읽는다", async () => {
    const c = await loadSkillCatalog([bundled]);
    const s = c.skills.find((x) => x.name === "mail-writing");
    if (s === undefined) throw new Error("no skill");
    expect(await readSkillFile(s, "references/guide.md")).toBe("가이드");
    expect(s.files).toContain("references/guide.md");
  });

  it.each([
    "../../secret.txt",
    "/etc/passwd",
    "references/../../secret.txt",
    "SKILL.md",
    "references\\x",
    "scripts/run.sh",
    "",
  ])("디렉터리 밖/허용 밖 경로 %j 는 거부", async (p) => {
    const c = await loadSkillCatalog([bundled]);
    const s = c.skills.find((x) => x.name === "mail-writing");
    if (s === undefined) throw new Error("no skill");
    await expect(readSkillFile(s, p)).rejects.toThrow(/경로|references|파일/);
  });

  it("심볼릭 링크는 거부한다", async () => {
    if (!linksOk) return;
    const c = await loadSkillCatalog([bundled]);
    const s = c.skills.find((x) => x.name === "mail-writing");
    if (s === undefined) throw new Error("no skill");
    await expect(readSkillFile(s, "references/link.md")).rejects.toThrow(/링크/);
    expect(s.files).not.toContain("references/link.md");
  });
});

describe("프롬프트 목록과 /skill 지정", () => {
  it("상한을 넘으면 자른다", () => {
    const many = Array.from({ length: 150 }, (_, i) => ({
      name: `s${i}`,
      description: "x".repeat(200),
    }));
    const r = skillListPrompt(many);
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(12 * 1024);
  });

  it("/skill-name 접두사를 뽑는다 (아는 이름만, 최대 5개)", () => {
    const known = new Set(["mail-writing", "humanizer"]);
    expect(extractSkillDirectives("/mail-writing /humanizer 팀장님께 메일", known)).toEqual({
      names: ["mail-writing", "humanizer"],
      rest: "팀장님께 메일",
    });
    expect(extractSkillDirectives("/unknown 안녕", known)).toEqual({
      names: [],
      rest: "/unknown 안녕",
    });
  });
});

describe("번들 스킬", () => {
  it("modules/agent/skills의 번들 스킬이 모두 로드된다 (T6.39)", async () => {
    const dir = fileURLToPath(new URL("../../../../modules/agent/skills", import.meta.url));
    const c = await loadSkillCatalog([{ kind: "bundled", id: "bundled", dir }]);
    expect(c.problems).toEqual([]);
    for (const n of [
      "email-inbox-triage",
      "humanizer",
      "document-to-action-items",
      "meeting-action-items",
      "weekly-review-planning",
      "mail-writing",
      "document-writing",
    ])
      expect(c.skills.map((s) => s.name)).toContain(n);
    for (const s of c.skills.filter((x) => x.metadata?.["modified"] === "true"))
      expect(s.metadata?.["source"]).toMatch(/hermes-agent@[0-9a-f]{40}/);
  });
});
