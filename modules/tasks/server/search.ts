import { asc, gt, inArray, taskProjects, tasks } from "@desk/db/tasks";
import type { IndexDocInput, SearchConnectorDef } from "@desk/module-sdk/server";
import { PRIORITY_LABELS, STATUS_LABELS, toStatus } from "../shared/types.ts";
import type { TaskService } from "./service.ts";

// 할 일 검색 커넥터 (T10.13, `IndexDoc.source = "task"`). 할 일 하나가 문서 하나다. externalId는 할 일 ID.

const BATCH = 500;

export function tasksConnector(svc: TaskService): SearchConnectorDef {
  return {
    source: "task",
    scan: async function* () {
      let after = "00000000-0000-0000-0000-000000000000";
      for (;;) {
        const rows = await svc.db
          .select({ id: tasks.id })
          .from(tasks)
          .where(gt(tasks.id, after))
          .orderBy(asc(tasks.id))
          .limit(BATCH);
        if (rows.length === 0) return;
        yield rows.map((r) => r.id);
        after = rows.at(-1)?.id ?? after;
        if (rows.length < BATCH) return;
      }
    },
    load: async (ids) => {
      const valid = ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
      if (valid.length === 0) return [];
      const rows = await svc.db.select().from(tasks).where(inArray(tasks.id, valid));
      const projects = new Map(
        (await svc.db.select().from(taskProjects)).map((p) => [p.id, p.name]),
      );
      return rows.map((r): IndexDocInput => {
        const project = r.projectId === null ? null : (projects.get(r.projectId) ?? null);
        const status = toStatus(r.status);
        return {
          externalId: r.id,
          uri: `/app/tasks?task=${r.id}`,
          title: r.title,
          body: [
            r.notes,
            r.tags.map((t) => `#${t}`).join(" "),
            project === null ? "" : `+${project}`,
          ]
            .filter((x) => x !== "")
            .join("\n"),
          updatedAt: r.updatedAt.toISOString(),
          meta: {
            status: STATUS_LABELS[status],
            due:
              r.dueDate === null
                ? null
                : `${r.dueDate}${r.dueTime === null ? "" : ` ${r.dueTime}`}`,
            priority: PRIORITY_LABELS[r.priority] ?? null,
            project,
          },
        };
      });
    },
  };
}
