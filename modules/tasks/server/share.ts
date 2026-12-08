import { defineShareHandler, type ShareHandlerDef } from "@desk/module-sdk/server";
import { z } from "zod";
import { taskInputSchema } from "../shared/types.ts";
import type { TaskService } from "./service.ts";

// 공유 타깃 "할 일" (T13.10, T13.13, ADR 053). 제목은 공유 제목 → 텍스트 첫 줄 → 링크 순서로 고르고,
// 나머지 텍스트와 링크는 메모에 넣는다. 빠른 메모는 "받은 할 일" 프로젝트(없으면 만든다)에 넣는다.

export const tasksShareOptions = z.object({
  projectId: z.uuid().nullable().default(null),
  /** 이름으로 프로젝트를 고른다 (없으면 만든다). projectId보다 뒤 */
  projectName: z.string().trim().min(1).max(100).optional(),
});

/** 공유 내용 → 할 일 제목/메모 */
export function taskFromShare(input: {
  title: string | null;
  text: string | null;
  url: string | null;
}): { title: string; notes: string } {
  const lines = (input.text ?? "").split("\n");
  const firstIdx = lines.findIndex((l) => l.trim() !== "");
  let title = input.title?.replace(/\s+/g, " ").trim() ?? "";
  let rest = input.text ?? "";
  if (title === "" && firstIdx >= 0) {
    title = (lines[firstIdx] ?? "").trim();
    rest = lines
      .slice(firstIdx + 1)
      .join("\n")
      .trim();
  }
  if (title === "" && input.url !== null) title = input.url;
  if (title === "") title = "공유한 항목";
  const notes = [rest.trim(), input.url !== null && input.url !== title ? input.url : ""]
    .filter((x) => x !== "")
    .join("\n\n");
  return { title: title.slice(0, 500), notes: notes.slice(0, 100_000) };
}

export function tasksShareHandler(svc: TaskService): ShareHandlerDef {
  return defineShareHandler({
    id: "tasks.task",
    options: tasksShareOptions,
    save: async (input, options) => {
      let projectId = options.projectId;
      if (projectId === null && options.projectName !== undefined) {
        const name = options.projectName;
        const found = (await svc.projects()).find((p) => p.name === name && !p.archived);
        projectId = found?.id ?? (await svc.createProject({ name, color: "#e05a8a" })).id;
      }
      const t = taskFromShare(input);
      const item = await svc.create(taskInputSchema.parse({ ...t, projectId }));
      return {
        summary: `할 일 '${item.title}'을(를) 만들었습니다`,
        link: `/app/tasks?task=${item.id}`,
      };
    },
  });
}
