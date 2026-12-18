import { aiBlockedResult, defineServerModule, type ModuleContext } from "@desk/module-sdk/server";
import { manifest } from "../manifest.ts";
import {
  mailAgentTools,
  READ_MAIL_DESCRIPTION,
  readMailInput,
  zonedDayEnd,
  zonedDayStart,
} from "./agent-tools.ts";
import { mailAutomation } from "./automation.ts";
import { errorText } from "./connect.ts";
import { DraftService } from "./drafts.ts";
import { IdentityService } from "./identities.ts";
import { mailResources } from "./resources.ts";
import { createMailApp } from "./routes.ts";
import { mailConnector } from "./search.ts";
import { MailService } from "./service.ts";

// mail 서버 (SPEC 7.6, T4.1~T4.20, ADR 023~025)

interface Services {
  svc: MailService;
  ids: IdentityService;
  drafts: DraftService;
}

const services = new WeakMap<ModuleContext, Services>();
function servicesOf(ctx: ModuleContext): Services {
  let s = services.get(ctx);
  if (s === undefined) {
    const svc = new MailService(ctx);
    const ids = new IdentityService(svc);
    s = { svc, ids, drafts: new DraftService(svc, ids) };
    services.set(ctx, s);
  }
  return s;
}

export const serverModule = defineServerModule({
  manifest,
  routes: (ctx) => {
    const s = servicesOf(ctx);
    return createMailApp(ctx, s.svc, s.ids, s.drafts).fetch;
  },
  init: async (ctx) => {
    const { svc, ids } = servicesOf(ctx);
    // T4.3: 5분마다 전체 동기화 (받은편지함은 IDLE로 바로 받는다)
    await ctx.jobs.register("sync", async () => {
      await ids.ensureDefaults();
      await svc.syncAll();
    });
    await ctx.jobs.schedule("sync", "*/5 * * * *");
    void svc
      .syncAll()
      .catch((err: unknown) =>
        ctx.logger.warn({ err: errorText(err) }, "initial mail sync failed"),
      );
  },
  onSettingsChange: async (_value, ctx) => {
    await servicesOf(ctx).svc.refreshIdle();
  },
  stop: async (ctx) => {
    await servicesOf(ctx).svc.stop();
  },
  searchSources: (ctx) => [
    {
      id: "mail",
      name: "메일",
      // T5.7: 검색 인덱스. 엔진을 못 쓰면 아래 DB 검색으로 대신한다
      connector: mailConnector(servicesOf(ctx).svc.store),
      search: async (query, opts) => {
        const res = await servicesOf(ctx).svc.list({ q: query, limit: opts.limit });
        return res.items.map((m) => ({
          id: m.id,
          title: m.subject || "(제목 없음)",
          snippet: `${m.from[0]?.name || m.from[0]?.address || ""} · ${m.snippet ?? ""}`.slice(
            0,
            200,
          ),
          link: `/app/mail?message=${m.id}`,
          meta: { from: m.from[0] ?? null, date: m.date },
        }));
      },
    },
  ],
  // 에이전트 도구 (T6.19, T6.30). 메일 본문은 외부 콘텐츠라 untrusted로 표시한다.
  agentTools: (ctx) => [
    ...mailAgentTools(ctx, servicesOf(ctx)),
    {
      name: "read_mail",
      description: READ_MAIL_DESCRIPTION,
      risk: "read",
      // 제목/보낸 사람/미리보기도 외부에서 온 글이다
      untrusted: true,
      input: readMailInput,
      execute: async (input: unknown) => {
        const q = readMailInput.parse(input);
        const tz = await ctx.timezone();
        const since = q.since === undefined ? null : zonedDayStart(q.since, tz);
        const until = q.until === undefined ? null : zonedDayEnd(q.until, tz);
        const res = await servicesOf(ctx).svc.list({
          limit: q.limit,
          folderKind: q.folder,
          ...(q.query === "" ? {} : { q: q.query }),
          ...(q.unread ? { unread: true } : {}),
          ...(q.from === undefined ? {} : { from: q.from }),
          ...(since === null ? {} : { since }),
          // until은 그날 끝까지 (다음 날 0시 미만)
          ...(until === null ? {} : { until }),
        });
        // 🔒 T10.18: AI 금지 폴더의 메일은 제목/미리보기 대신 표시만 남긴다
        return Promise.all(
          res.items.map(async (m) =>
            (await ctx.aiPolicy.check({ kind: "mail", id: m.id })).allowed
              ? { id: m.id, subject: m.subject, from: m.from, date: m.date, snippet: m.snippet }
              : { id: m.id, ...aiBlockedResult("메일") },
          ),
        );
      },
    },
  ],
  resources: (ctx) => mailResources(servicesOf(ctx).svc),
  // 모듈 SDK v9: 자동화 트리거/동작 (ADR 049)
  automation: (ctx) => mailAutomation(servicesOf(ctx).svc),
  health: async (ctx) => {
    const { accounts } = await servicesOf(ctx).svc.overview();
    const failing = accounts.filter(
      (a) => a.status !== "ok" || a.folders.some((f) => f.lastError !== null),
    );
    if (failing.length === 0) return { status: "ok" };
    return { status: "degraded", message: `${failing.length}개 메일 계정 오류` };
  },
});
