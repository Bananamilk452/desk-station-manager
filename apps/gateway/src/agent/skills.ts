import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

// 에이전트 스킬 로더 (T6.36, T6.37, ADR 030) 🔒
// agentskills.io 형식: `<root>/<name>/SKILL.md` (YAML 프론트매터 + 마크다운) + references/ assets/ scripts/.
// 소스 우선순위: 사용자(파일 볼륨 /.agent/skills) > 모듈(agentSkills) > 번들. 같은 이름이면 앞이 이기고 뒤는 "가려짐"으로 표시한다.
// 스킬은 권한을 바꾸지 못한다: `allowed-tools`는 읽기만 하고 무시한다.

export const SKILL_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const MAX_SKILL_MD_BYTES = 64 * 1024;
export const MAX_SKILL_FILE_BYTES = 256 * 1024;
export const MAX_SKILLS_IN_PROMPT = 100;
export const MAX_SKILL_LIST_CHARS = 12 * 1024;

export type SkillSourceKind = "user" | "module" | "bundled";

export interface SkillSource {
  kind: SkillSourceKind;
  /** 모듈 ID (module), 없으면 kind 이름 */
  id: string;
  dir: string;
}

const frontmatterSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(64)
      .regex(SKILL_NAME_PATTERN, "name은 소문자/숫자/하이픈만 (앞뒤·연속 하이픈 금지)"),
    description: z.string().trim().min(1).max(1024),
    license: z.string().max(200).optional(),
    compatibility: z.string().max(500).optional(),
    metadata: z.unknown().optional(),
    "allowed-tools": z.unknown().optional(),
  })
  .loose();

export interface Skill {
  name: string;
  description: string;
  license: string | null;
  compatibility: string | null;
  /** 문자열 맵이면 그대로, 아니면 null (Hermes 호환으로 거부하지는 않는다) */
  metadata: Record<string, string> | null;
  /** 사양 밖 필드 (version, author 등) */
  extra: Record<string, unknown>;
  /** 표시만 하고 무시한다 */
  allowedTools: string | null;
  body: string;
  source: SkillSource;
  dir: string;
  /** references/, assets/ 안의 파일 목록 (상대 경로) */
  files: string[];
  /** scripts/ 안의 파일 목록. 실행은 run_skill_script(destructive, 승인 + 재인증)로만 (T7.14) */
  scripts: string[];
}

export interface SkillProblem {
  dir: string;
  source: SkillSource;
  reason: string;
}

export interface SkillCatalog {
  /** 이긴 스킬 */
  skills: Skill[];
  /** 같은 이름의 앞 소스에 가려진 스킬 */
  shadowed: Skill[];
  /** 로드 거부된 디렉터리와 이유 */
  problems: SkillProblem[];
}

export function splitFrontmatter(text: string): { yaml: string; body: string } | null {
  const t = text.replace(/^\uFEFF/, "");
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(t);
  if (m === null) return null;
  return { yaml: m[1] ?? "", body: m[2] ?? "" };
}

export function parseSkillMd(
  text: string,
  dirName: string,
): Omit<Skill, "source" | "dir" | "files" | "scripts"> {
  const fm = splitFrontmatter(text);
  if (fm === null) throw new Error("SKILL.md에 YAML 프론트매터(---)가 없습니다");
  let raw: unknown;
  try {
    raw = parseYaml(fm.yaml, { maxAliasCount: 10 });
  } catch {
    throw new Error("프론트매터 YAML을 읽을 수 없습니다");
  }
  const parsed = frontmatterSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `프론트매터 오류: ${issue?.path.join(".") ?? ""} ${issue?.message ?? ""}`.trim(),
    );
  }
  const d = parsed.data;
  if (d.name !== dirName)
    throw new Error(`name '${d.name}'이 디렉터리 이름 '${dirName}'과 다릅니다`);
  const metaParse = z.record(z.string(), z.string()).safeParse(d.metadata);
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(d)) {
    if (
      !["name", "description", "license", "compatibility", "metadata", "allowed-tools"].includes(k)
    )
      extra[k] = v;
  }
  if (d.metadata !== undefined && !metaParse.success) extra["metadata"] = d.metadata;
  const allowed = d["allowed-tools"];
  return {
    name: d.name,
    description: d.description,
    license: d.license ?? null,
    compatibility: d.compatibility ?? null,
    metadata: metaParse.success ? metaParse.data : null,
    extra,
    allowedTools:
      allowed === undefined
        ? null
        : typeof allowed === "string"
          ? allowed
          : JSON.stringify(allowed),
    body: fm.body.trim(),
  };
}

async function isPlainDir(p: string): Promise<boolean> {
  try {
    const s = await lstat(p);
    return s.isDirectory() && !s.isSymbolicLink();
  } catch {
    return false;
  }
}

/** references/, assets/ 아래 일반 파일 (심볼릭 링크 제외, 최대 200개) */
async function listSkillFiles(
  dir: string,
  subs: string[] = ["references", "assets"],
): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string, depth: number) => {
    if (depth > 4 || out.length >= 200) return;
    let entries;
    try {
      entries = await readdir(path.join(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) await walk(r, depth + 1);
      else if (e.isFile()) out.push(r);
    }
  };
  for (const sub of subs) if (await isPlainDir(path.join(dir, sub))) await walk(sub, 1);
  return out.toSorted();
}

async function loadSource(
  src: SkillSource,
): Promise<{ skills: Skill[]; problems: SkillProblem[] }> {
  const skills: Skill[] = [];
  const problems: SkillProblem[] = [];
  if (!(await isPlainDir(src.dir))) return { skills, problems };
  const entries = await readdir(src.dir, { withFileTypes: true });
  for (const e of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isDirectory() || e.isSymbolicLink() || e.name.startsWith(".")) continue;
    const dir = path.join(src.dir, e.name);
    const md = path.join(dir, "SKILL.md");
    try {
      const st = await lstat(md);
      if (st.isSymbolicLink() || !st.isFile()) throw new Error("SKILL.md가 없습니다");
      if (st.size > MAX_SKILL_MD_BYTES) throw new Error("SKILL.md가 64KB를 넘습니다");
      const parsed = parseSkillMd(await readFile(md, "utf8"), e.name);
      skills.push({
        ...parsed,
        source: src,
        dir,
        files: await listSkillFiles(dir),
        scripts: await listSkillFiles(dir, ["scripts"]),
      });
    } catch (err) {
      problems.push({
        dir: e.name,
        source: src,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { skills, problems };
}

/** 소스를 우선순위 순서(사용자 → 모듈 → 번들)로 받아 합친다 */
export async function loadSkillCatalog(sources: SkillSource[]): Promise<SkillCatalog> {
  const order: Record<SkillSourceKind, number> = { user: 0, module: 1, bundled: 2 };
  const sorted = sources.toSorted((a, b) => order[a.kind] - order[b.kind]);
  const byName = new Map<string, Skill>();
  const shadowed: Skill[] = [];
  const problems: SkillProblem[] = [];
  for (const src of sorted) {
    const r = await loadSource(src);
    problems.push(...r.problems);
    for (const s of r.skills) {
      if (byName.has(s.name)) shadowed.push(s);
      else byName.set(s.name, s);
    }
  }
  return {
    skills: [...byName.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
    shadowed,
    problems,
  };
}

/**
 * 스킬 부속 파일 읽기 (read_skill_file). 경로는 스킬 디렉터리 하위의 references/ 또는 assets/만,
 * `..`/절대 경로/백슬래시/심볼릭 링크 거부, 256KB 제한, 텍스트만.
 */
export async function readSkillFile(skill: Skill, relInput: string): Promise<string> {
  const rel = relInput.normalize("NFC").replace(/^\.\/+/, "");
  // oxlint-disable-next-line no-control-regex
  if (rel === "" || rel.length > 512 || /[\\\u0000-\u001f]/.test(rel) || path.posix.isAbsolute(rel))
    throw new Error("경로 형식이 올바르지 않습니다");
  const parts = rel.split("/");
  if (parts.some((p) => p === "" || p === "." || p === ".."))
    throw new Error("경로 형식이 올바르지 않습니다");
  if (parts[0] !== "references" && parts[0] !== "assets")
    throw new Error("references/ 또는 assets/ 아래 파일만 읽을 수 있습니다");
  const rootReal = await realpath(skill.dir);
  let cur = rootReal;
  for (const p of parts) {
    cur = path.join(cur, p);
    const st = await lstat(cur).catch(() => null);
    if (st === null) throw new Error("파일을 찾을 수 없습니다");
    if (st.isSymbolicLink()) throw new Error("심볼릭 링크는 읽을 수 없습니다");
  }
  const rp = path.relative(rootReal, cur);
  if (rp.startsWith("..") || path.isAbsolute(rp)) throw new Error("스킬 디렉터리 밖입니다");
  const st = await lstat(cur);
  if (!st.isFile()) throw new Error("파일이 아닙니다");
  if (st.size > MAX_SKILL_FILE_BYTES) throw new Error("파일이 256KB를 넘습니다");
  const buf = await readFile(cur);
  if (buf.includes(0)) throw new Error("텍스트 파일만 읽을 수 있습니다");
  return buf.toString("utf8");
}

export const MAX_SKILL_BUNDLE_BYTES = 4 * 1024 * 1024;
const MAX_SKILL_BUNDLE_FILES = 300;

/** 스킬 스크립트 경로 검사 (run_skill_script, T7.14) 🔒: scripts/ 아래, `..`/절대 경로/백슬래시/제어 문자 거부 */
export function checkSkillScriptPath(skill: Skill, relInput: string): string {
  const rel = relInput.normalize("NFC").replace(/^\.\/+/, "");
  // oxlint-disable-next-line no-control-regex
  if (rel === "" || rel.length > 512 || /[\\\u0000-\u001f]/.test(rel) || path.posix.isAbsolute(rel))
    throw new Error("경로 형식이 올바르지 않습니다");
  const parts = rel.split("/");
  if (parts.some((p) => p === "" || p === "." || p === ".."))
    throw new Error("경로 형식이 올바르지 않습니다");
  if (parts[0] !== "scripts" || parts.length < 2)
    throw new Error("scripts/ 아래 파일만 실행할 수 있습니다");
  if (!skill.scripts.includes(rel)) throw new Error(`스킬에 없는 스크립트입니다: ${rel}`);
  return rel;
}

/**
 * 스킬 디렉터리 전체를 terminal로 보낼 번들로 읽는다 🔒. 심볼릭 링크는 건너뛰고(디렉터리 밖을 가리킬 수 있다),
 * 실경로가 스킬 디렉터리 안인지 확인한다. 파일 300개, 합계 4MB 제한.
 */
export async function collectSkillBundle(
  skill: Skill,
): Promise<Array<{ path: string; data: Buffer }>> {
  const rootReal = await realpath(skill.dir);
  const out: Array<{ path: string; data: Buffer }> = [];
  let total = 0;
  const walk = async (rel: string, depth: number) => {
    if (depth > 6) return;
    const entries = await readdir(path.join(rootReal, rel), { withFileTypes: true });
    for (const e of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        await walk(r, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      const abs = path.join(rootReal, ...r.split("/"));
      const rp = path.relative(rootReal, await realpath(abs));
      if (rp.startsWith("..") || path.isAbsolute(rp)) continue;
      const st = await lstat(abs);
      total += st.size;
      if (out.length >= MAX_SKILL_BUNDLE_FILES || total > MAX_SKILL_BUNDLE_BYTES)
        throw new Error("스킬 디렉터리가 너무 큽니다 (파일 300개, 4MB 이하)");
      out.push({ path: r, data: await readFile(abs) });
    }
  };
  await walk("", 0);
  return out;
}

/** 시스템 프롬프트의 스킬 목록 (이름 + 설명만, 상한 적용) */
export function skillListPrompt(skills: Array<{ name: string; description: string }>): {
  text: string;
  truncated: boolean;
} {
  const lines: string[] = [];
  let size = 0;
  let truncated = false;
  for (const s of skills.slice(0, MAX_SKILLS_IN_PROMPT)) {
    const line = `- ${s.name}: ${s.description.replace(/\s+/g, " ")}`;
    if (size + line.length > MAX_SKILL_LIST_CHARS) {
      truncated = true;
      break;
    }
    lines.push(line);
    size += line.length + 1;
  }
  if (skills.length > MAX_SKILLS_IN_PROMPT) truncated = true;
  return { text: lines.join("\n"), truncated };
}

/** 입력 맨 앞의 `/skill-name` 지정 (최대 5개). 남은 글을 돌려준다 */
export function extractSkillDirectives(
  input: string,
  known: Set<string>,
): { names: string[]; rest: string } {
  const names: string[] = [];
  let rest = input.trimStart();
  for (;;) {
    const m = /^\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/.exec(rest);
    if (m === null || names.length >= 5) break;
    const name = m[1] ?? "";
    if (!known.has(name)) break;
    if (!names.includes(name)) names.push(name);
    rest = rest.slice(m[0].length).trimStart();
  }
  return { names, rest };
}
