import { and, desc, eq, schema, sql, type Database } from "@desk/db";
import { AppError, ErrorCode } from "@desk/shared";
import { z } from "zod";
import type { AuditService } from "../core/audit.ts";
import { scrubString } from "../core/redact.ts";
import type { MemoryService } from "./memory.ts";

// 답변 피드백 (T15.18): assistant 답변마다 👍/👎 + 코멘트. 👎 코멘트는 사용자 피드백으로 메모리에 저장하고
// (사용자가 쓴 글만), 평가 시나리오 후보로 내보낸다 (`GET /api/agent/feedback`).

export const feedbackInputSchema = z.object({
  eventIndex: z.number().int().min(0).max(100_000),
  /** 1 좋음, -1 나쁨, 0 지우기 */
  rating: z.union([z.literal(1), z.literal(-1), z.literal(0)]),
  comment: z.string().trim().max(2000).optional(),
});
export type FeedbackInput = z.infer<typeof feedbackInputSchema>;

export interface FeedbackItem {
  eventIndex: number;
  rating: 1 | -1;
  comment: string | null;
  updatedAt: string;
}

export interface FeedbackExport extends FeedbackItem {
  runId: string;
  runTitle: string;
  /** 그 답변 앞의 사용자 발화 */
  question: string;
  answer: string;
}

const eventShape = z.object({ type: z.string(), text: z.string().optional() }).loose();

/** 화면 기록에서 eventIndex의 답변과 그 앞의 사용자 발화 */
export function answerAt(
  events: unknown[],
  index: number,
): { answer: string; question: string } | null {
  const e = eventShape.safeParse(events[index]);
  if (!e.success || e.data.type !== "assistant") return null;
  let question = "";
  for (let i = index - 1; i >= 0; i--) {
    const p = eventShape.safeParse(events[i]);
    if (p.success && p.data.type === "user") {
      question = p.data.text ?? "";
      break;
    }
  }
  return { answer: e.data.text ?? "", question };
}

const rating = (n: number): 1 | -1 => (n > 0 ? 1 : -1);

export interface FeedbackService {
  set: (runId: string, input: FeedbackInput) => Promise<{ remembered: boolean }>;
  forRun: (runId: string) => Promise<FeedbackItem[]>;
  list: (opts: { rating?: 1 | -1; limit: number }) => Promise<FeedbackExport[]>;
}

export function createFeedbackService(deps: {
  db: Database;
  audit: AuditService;
  memory: Pick<MemoryService, "retainFeedback">;
}): FeedbackService {
  const { db } = deps;
  const runOf = async (runId: string) => {
    const run = await db.query.agentRuns.findFirst({ where: eq(schema.agentRuns.id, runId) });
    if (run === undefined) throw new AppError(ErrorCode.NotFound, "대화를 찾을 수 없습니다");
    return run;
  };

  return {
    set: async (runId, input) => {
      const run = await runOf(runId);
      const at = answerAt(run.events, input.eventIndex);
      if (at === null) throw new AppError(ErrorCode.BadRequest, "답변이 아닌 항목입니다");
      const where = and(
        eq(schema.agentFeedback.runId, runId),
        eq(schema.agentFeedback.eventIndex, input.eventIndex),
      );
      if (input.rating === 0) {
        await db.delete(schema.agentFeedback).where(where);
        await deps.audit.record({ action: "agent.feedback.clear", target: runId });
        return { remembered: false };
      }
      const comment =
        input.comment === undefined || input.comment === "" ? null : scrubString(input.comment);
      await db
        .insert(schema.agentFeedback)
        .values({ runId, eventIndex: input.eventIndex, rating: input.rating, comment })
        .onConflictDoUpdate({
          target: [schema.agentFeedback.runId, schema.agentFeedback.eventIndex],
          set: { rating: input.rating, comment, updatedAt: sql`now()` },
        });
      await deps.audit.record({
        action: "agent.feedback",
        target: runId,
        meta: { rating: input.rating, comment: comment !== null },
      });
      let remembered = false;
      if (input.rating === -1 && comment !== null)
        // 🔒 오염된 대화의 사용자 발화는 공유 받은 외부 콘텐츠일 수 있어 넣지 않는다
        remembered = await deps.memory
          .retainFeedback({ runId, comment, question: run.tainted ? "" : at.question })
          .catch(() => false);
      return { remembered };
    },

    forRun: async (runId) => {
      const rows = await db
        .select()
        .from(schema.agentFeedback)
        .where(eq(schema.agentFeedback.runId, runId));
      return rows.map((r) => ({
        eventIndex: r.eventIndex,
        rating: rating(r.rating),
        comment: r.comment,
        updatedAt: r.updatedAt.toISOString(),
      }));
    },

    list: async (opts) => {
      const rows = await db
        .select({ f: schema.agentFeedback, run: schema.agentRuns })
        .from(schema.agentFeedback)
        .innerJoin(schema.agentRuns, eq(schema.agentRuns.id, schema.agentFeedback.runId))
        .where(opts.rating === undefined ? undefined : eq(schema.agentFeedback.rating, opts.rating))
        .orderBy(desc(schema.agentFeedback.updatedAt))
        .limit(opts.limit);
      return rows.map(({ f, run }) => {
        const at = answerAt(run.events, f.eventIndex);
        return {
          runId: run.id,
          runTitle: run.title,
          eventIndex: f.eventIndex,
          rating: rating(f.rating),
          comment: f.comment,
          updatedAt: f.updatedAt.toISOString(),
          question: at?.question ?? "",
          answer: (at?.answer ?? "").slice(0, 4000),
        };
      });
    },
  };
}
