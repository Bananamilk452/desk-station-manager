import type { AiPolicyVerdict, ModuleContext } from "@desk/module-sdk/server";
import { resolveSafePath, toVirtualPath } from "./safe-path.ts";

// AI 금지 폴더 판단 (T10.18) 🔒 파일/메모 읽기 도구가 같이 쓴다.
// 루트 안의 심볼릭 링크로 금지 폴더에 돌아 들어가는 경우를 막으려고, 입력 경로와 링크를 푼 실제 경로를 모두 본다.

export async function checkAiPath(
  ctx: Pick<ModuleContext, "aiPolicy">,
  root: string,
  input: string,
  kind: "file" | "note" = "file",
): Promise<AiPolicyVerdict> {
  const r = await resolveSafePath(root, input);
  const paths = new Set([r.virtual]);
  const real = await toVirtualPath(root, r.real);
  if (real !== null) paths.add(real.normalize("NFC"));
  for (const p of paths) {
    const v = await ctx.aiPolicy.check({ kind, id: p });
    if (!v.allowed) return v;
  }
  return { allowed: true };
}
