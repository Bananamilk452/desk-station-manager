import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractZip } from "@desk/module-files/archive";
import { AppError, ErrorCode } from "@desk/shared";
import { MAX_SKILL_MD_BYTES, parseSkillMd } from "./skills.ts";

// 스킬 zip 가져오기 (T6.38, ADR 030) 🔒
// UI(재인증)에서만. files의 extractZip(zip slip 방지, 심볼릭 링크 항목 건너뜀)으로 임시 폴더에 푼 뒤
// SKILL.md를 검증하고 사용자 스킬 폴더(/.agent/skills/<name>)로 옮긴다. 가져온 스킬은 기본 꺼짐.

export const SKILL_ZIP_LIMITS = { maxEntries: 300, maxTotalBytes: 20 * 1024 * 1024 };

export async function importSkill(
  zip: Buffer,
  userSkillsDir: string,
): Promise<{ name: string; files: number }> {
  const work = await mkdtemp(path.join(tmpdir(), "desk-skill-"));
  try {
    const zipPath = path.join(work, "upload.zip");
    const root = path.join(work, "root");
    await mkdir(root);
    await writeFile(zipPath, zip);
    let extracted;
    try {
      extracted = await extractZip(
        root,
        zipPath,
        "/",
        "skip",
        { signal: AbortSignal.timeout(60_000) },
        SKILL_ZIP_LIMITS,
      );
    } catch (err) {
      throw new AppError(
        ErrorCode.BadRequest,
        `zip을 풀 수 없습니다: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    // SKILL.md가 맨 위에 있거나, 폴더 하나 안에 있어야 한다
    let skillDir = root;
    const top = (await readdir(root, { withFileTypes: true })).filter(
      (e) => !e.name.startsWith("__MACOSX"),
    );
    if (!top.some((e) => e.isFile() && e.name === "SKILL.md")) {
      const dirs = top.filter((e) => e.isDirectory());
      if (dirs.length !== 1 || top.length !== 1)
        throw new AppError(
          ErrorCode.BadRequest,
          "zip 맨 위(또는 폴더 하나 안)에 SKILL.md가 있어야 합니다",
        );
      skillDir = path.join(root, dirs[0]?.name ?? "");
    }
    const mdPath = path.join(skillDir, "SKILL.md");
    const st = await stat(mdPath).catch(() => null);
    if (st === null || !st.isFile())
      throw new AppError(ErrorCode.BadRequest, "SKILL.md가 없습니다");
    if (st.size > MAX_SKILL_MD_BYTES)
      throw new AppError(ErrorCode.BadRequest, "SKILL.md가 64KB를 넘습니다");
    const text = await readFile(mdPath, "utf8");
    // 이름 검사를 위해 frontmatter의 name을 먼저 읽고 그 이름을 디렉터리 이름으로 쓴다
    const nameMatch = /^---\r?\n[\s\S]*?^name:\s*["']?([^"'\r\n]+)["']?\s*$/m.exec(text);
    const name = nameMatch?.[1]?.trim() ?? "";
    let parsed;
    try {
      parsed = parseSkillMd(text, name);
    } catch (err) {
      throw new AppError(ErrorCode.BadRequest, err instanceof Error ? err.message : String(err));
    }
    const dest = path.join(userSkillsDir, parsed.name);
    if ((await stat(dest).catch(() => null)) !== null)
      throw new AppError(
        ErrorCode.Conflict,
        `같은 이름의 사용자 스킬이 이미 있습니다: ${parsed.name}`,
      );
    await mkdir(userSkillsDir, { recursive: true });
    await cp(skillDir, dest, {
      recursive: true,
      verbatimSymlinks: true,
      errorOnExist: true,
      force: false,
    });
    return { name: parsed.name, files: extracted.files };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
