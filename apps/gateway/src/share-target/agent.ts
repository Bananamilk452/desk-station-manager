import { saveSharedFiles } from "@desk/module-files/share";
import { defineShareHandler, type ShareHandlerDef } from "@desk/module-sdk/server";
import { AppError, ErrorCode } from "@desk/shared";
import { z } from "zod";
import type { AgentService } from "../agent/service.ts";
import { wrapUntrusted } from "../agent/untrusted.ts";
import type { LlmService } from "../llm/service.ts";

// 공유 타깃 "에이전트" (T13.10, T13.11, ADR 053) 🔒
// - 공유 내용은 외부 콘텐츠다: `<untrusted_content>`로 감싸고 run을 오염(tainted)으로 시작한다.
//   그래서 external 도구는 사용자가 위험도를 낮췄어도 항상 승인 + 재인증이다 (agent/policy.ts).
// - 사용자가 `/share` 화면에서 직접 쓴 요청(`instruction`)만 감싸지 않는다.
// - 첨부는 파일 볼륨에 저장하고 경로만 알린다(에이전트 파일 도구로 읽는다).
// - 이 핸들러는 세션이 있는 `/share` 화면에서만 쓴다. `/api/capture`(토큰)에는 연결하지 않는다.

export const AGENT_SHARE_FOLDER = "/Inbox/에이전트 첨부";
const DEFAULT_INSTRUCTION = "아래 공유한 내용을 읽고 핵심을 정리해 주세요.";

export function agentShareMessage(
  instruction: string,
  shared: { title: string | null; text: string | null; url: string | null; files: string[] },
): string {
  const lines: string[] = [];
  if (shared.title !== null) lines.push(`제목: ${shared.title}`);
  if (shared.url !== null) lines.push(`링크: ${shared.url}`);
  if (shared.text !== null) lines.push("", shared.text);
  if (shared.files.length > 0)
    lines.push("", "첨부 파일 (파일 볼륨 경로):", ...shared.files.map((f) => `- ${f}`));
  const req = instruction.trim() === "" ? DEFAULT_INSTRUCTION : instruction.trim();
  return `${req}\n\n다른 앱에서 공유한 내용입니다:\n${wrapUntrusted("share", lines.join("\n"))}`;
}

export function agentShareHandler(deps: {
  agent: AgentService;
  llm: LlmService;
  filesRoot: string;
}): ShareHandlerDef {
  return defineShareHandler({
    id: "agent.chat",
    options: z.object({ instruction: z.string().max(4000).default("") }),
    save: async (input, options, sctx) => {
      if (sctx.via !== "share")
        throw new AppError(ErrorCode.Forbidden, "에이전트는 공유 화면에서만 시작합니다");
      if (!(await deps.llm.available("agent")))
        throw new AppError(
          ErrorCode.LlmNotConfigured,
          "에이전트 모델이 설정되지 않았습니다. LLM 설정에서 모델을 고르세요",
        );
      const files =
        input.files.length === 0
          ? []
          : await saveSharedFiles(deps.filesRoot, AGENT_SHARE_FOLDER, input.files);
      const text = agentShareMessage(options.instruction, { ...input, files });
      const title =
        options.instruction.trim() !== ""
          ? options.instruction
          : `공유: ${input.title ?? input.url ?? input.text?.slice(0, 40) ?? "첨부"}`;
      const { runId } = await deps.agent.start(text, { tainted: true, title });
      return {
        summary: "에이전트 새 대화를 시작했습니다",
        link: `/app/agent?run=${runId}`,
      };
    },
  });
}
