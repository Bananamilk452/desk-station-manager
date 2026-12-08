import type { ShareOptionsProps } from "@desk/module-sdk/web";
import { Label } from "@desk/ui/components/label";
import { useEffect, useState } from "react";
import type { Project } from "../shared/types.ts";
import { tasksApi } from "./api.ts";

// 공유 받기 "할 일" 저장 옵션 (T13.10): 프로젝트 고르기

export default function TasksShareOptions({ value, onChange }: ShareOptionsProps) {
  const [projects, setProjects] = useState<Project[]>([]);
  useEffect(() => {
    let cancelled = false;
    tasksApi
      .projects()
      .then((r) => !cancelled && setProjects(r.items.filter((p) => !p.archived)))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  const projectId = typeof value["projectId"] === "string" ? value["projectId"] : "";
  return (
    <div className="grid gap-1.5 text-sm" data-testid="share-options-tasks">
      <Label htmlFor="share-task-project">프로젝트</Label>
      <select
        id="share-task-project"
        className="h-10 rounded-md border bg-background px-2"
        value={projectId}
        onChange={(e) =>
          onChange({ ...value, projectId: e.target.value === "" ? null : e.target.value })
        }
      >
        <option value="">없음</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </div>
  );
}
