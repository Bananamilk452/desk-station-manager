import { defineServerModule, type ModuleContext } from "@desk/module-sdk/server";
import { z } from "zod";
import { manifest } from "../manifest.ts";
import { createContactsApp } from "./routes.ts";
import { contactsConnector } from "./search.ts";
import { ContactsService } from "./service.ts";

// contacts 서버 (SPEC 7.5, T3.25~T3.33)

const services = new WeakMap<ModuleContext, ContactsService>();
function serviceOf(ctx: ModuleContext): ContactsService {
  let s = services.get(ctx);
  if (s === undefined) {
    s = new ContactsService(ctx);
    services.set(ctx, s);
  }
  return s;
}

export const serverModule = defineServerModule({
  manifest,
  routes: (ctx) => createContactsApp(ctx, serviceOf(ctx)).fetch,
  init: async (ctx) => {
    if (ctx.localDav === null) return;
    const svc = serviceOf(ctx);
    await svc
      .ensureAddressBook()
      .catch((err: unknown) =>
        ctx.logger.warn(
          { err: err instanceof Error ? err.message : String(err) },
          "address book unavailable",
        ),
      );
    // 폰에서 바꾼 내용을 주기적으로 캐시에 반영한다
    await ctx.jobs.register("sync", async () => {
      await svc.sync(true);
    });
    await ctx.jobs.schedule("sync", "*/10 * * * *");
  },
  // 스포트라이트 `@`, 통합 검색 (5단계에서 소비)
  searchSources: (ctx) => [
    {
      id: "contacts",
      name: "연락처",
      connector: contactsConnector(serviceOf(ctx)),
      // 엔진을 못 쓸 때 (전화번호 정규화 포함 직접 검색)
      search: async (query, opts) =>
        (await serviceOf(ctx).lookup(query, opts.limit)).map((c) => ({
          id: c.uid,
          title: c.name,
          snippet: [c.email, c.phone, c.org].filter((x) => x !== null && x !== "").join(" · "),
          link: `/app/contacts?uid=${encodeURIComponent(c.uid)}`,
          meta: { email: c.email, phone: c.phone, org: c.org },
        })),
    },
  ],
  // 에이전트 도구 (6단계에서 등록). 읽기 전용이라 승인 없이 실행된다.
  agentTools: (ctx) => [
    {
      name: "contacts_search",
      description: "이름, 이메일, 전화번호 일부로 연락처를 찾는다",
      risk: "read",
      input: z.object({
        query: z.string().min(1).max(100),
        limit: z.number().int().min(1).max(20).default(5),
      }),
      execute: async (input: unknown) => {
        const q = z.object({ query: z.string(), limit: z.number().default(5) }).parse(input);
        return serviceOf(ctx).lookup(q.query, q.limit);
      },
    },
  ],
  health: (ctx) =>
    Promise.resolve(
      ctx.localDav === null
        ? { status: "degraded", message: "Radicale이 설정되지 않았습니다" }
        : { status: "ok" },
    ),
});
