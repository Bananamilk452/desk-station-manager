import { and, count, desc, eq, isNull, schema, sql, type Database } from "@desk/db";
import type { NotificationCategoryDef, NotificationChannel, NotifyInput } from "@desk/module-sdk";
import { AppError, ErrorCode, type NotificationItem, type NotificationPrefs } from "@desk/shared";
import webpush from "web-push";
import type { JobRunner } from "../jobs/queue.ts";
import type { Logger } from "../logger.ts";
import type { NotificationBus } from "./bus.ts";
import { CategoryRateLimiter, planDelivery, pushTopic, toChannel } from "./policy.ts";

// 알림 코어 (T1.51~T1.61, SPEC 7.11). 모듈은 notify()만 부르고, 채널은 여기서 정한다.

export const DELIVER_JOB = "notifications.deliver";
const DEFAULT_RATE_PER_MINUTE = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PushSubscriptionKeys {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushSender {
  send: (
    sub: PushSubscriptionKeys,
    payload: string,
    opts: { TTL: number; urgency: "low" | "normal" | "high"; topic?: string },
  ) => Promise<{ statusCode: number }>;
}

/** web-push 구현. 410/404는 예외 대신 상태 코드로 돌려준다. */
export function createWebPushSender(
  vapid: { publicKey: string; privateKey: string },
  subject: string,
): PushSender {
  return {
    send: async (sub, payload, opts) => {
      try {
        const res = await webpush.sendNotification(sub, payload, {
          vapidDetails: { subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
          TTL: opts.TTL,
          urgency: opts.urgency,
          ...(opts.topic === undefined ? {} : { topic: opts.topic }),
          timeout: 15_000,
        });
        return { statusCode: res.statusCode };
      } catch (err) {
        if (err instanceof webpush.WebPushError) return { statusCode: err.statusCode };
        throw err;
      }
    },
  };
}

export interface RegisteredCategory extends NotificationCategoryDef {
  moduleId: string;
  moduleName: string;
}

export type NotifyResult =
  | { id: string; collapsed: boolean }
  | { skipped: "disabled" | "rate_limited" };

export interface NotificationService {
  registerCategory: (c: RegisteredCategory) => void;
  categories: () => RegisteredCategory[];
  notify: (input: NotifyInput, opts?: { channel?: NotificationChannel }) => Promise<NotifyResult>;
  /** 작업 큐 워커가 호출 */
  deliver: (
    id: string,
    channel?: NotificationChannel,
  ) => Promise<{ toast: boolean; push: boolean; pushSent: number; pushRemoved: number }>;
  list: (q: {
    unreadOnly: boolean;
    category?: string;
    cursor?: string;
    limit: number;
  }) => Promise<{ items: NotificationItem[]; unreadCount: number; nextCursor: string | null }>;
  markRead: (id: string) => Promise<boolean>;
  markAllRead: () => Promise<number>;
  remove: (id: string) => Promise<boolean>;
  removeRead: () => Promise<number>;
  getPrefs: (alwaysBoth: boolean) => Promise<NotificationPrefs>;
  setPref: (category: string, enabled: boolean, channel: NotificationChannel) => Promise<void>;
  registerActionHandler: (category: string, fn: ActionHandler) => void;
  runAction: (id: string, actionId: string) => Promise<void>;
}

export type ActionHandler = (
  notificationId: string,
  actionId: string,
  info: { tag: string | null; link: string | null },
) => Promise<void>;

export interface NotificationServiceDeps {
  db: Database;
  logger: Logger;
  bus: NotificationBus;
  jobs: JobRunner;
  push: PushSender;
  alwaysBoth: () => Promise<boolean>;
  now?: () => number;
}

export function toItem(r: typeof schema.notifications.$inferSelect): NotificationItem {
  const severity =
    r.severity === "success" || r.severity === "warning" || r.severity === "error"
      ? r.severity
      : "info";
  return {
    id: r.id,
    category: r.category,
    title: r.title,
    body: r.body,
    link: r.link,
    actions: r.actions ?? null,
    severity,
    tag: r.tag,
    count: r.count,
    readAt: r.readAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function createNotificationService(deps: NotificationServiceDeps): NotificationService {
  const { db, logger, bus } = deps;
  const categories = new Map<string, RegisteredCategory>();
  const limiter = new CategoryRateLimiter(deps.now);
  const actionHandlers = new Map<string, ActionHandler>();

  const prefOf = async (category: string) => {
    const def = categories.get(category);
    if (def === undefined)
      throw new AppError(ErrorCode.NotFound, `알 수 없는 알림 카테고리: ${category}`);
    const row = await db.query.notificationPrefs.findFirst({
      where: eq(schema.notificationPrefs.category, category),
    });
    const channel = toChannel(row?.channel, def.defaultChannel);
    return { def, enabled: row?.enabled ?? def.defaultEnabled, channel };
  };

  const service: NotificationService = {
    registerCategory: (c) => {
      if (categories.has(c.id)) throw new Error(`알림 카테고리 중복: ${c.id}`);
      categories.set(c.id, c);
    },
    categories: () => [...categories.values()],

    notify: async (input, opts = {}) => {
      const pref = await prefOf(input.category);
      if (!pref.enabled && opts.channel === undefined) return { skipped: "disabled" };
      if (!limiter.allow(input.category, pref.def.rateLimitPerMinute ?? DEFAULT_RATE_PER_MINUTE)) {
        logger.warn({ category: input.category }, "notification rate limited");
        return { skipped: "rate_limited" };
      }

      const values = {
        category: input.category,
        title: input.title.slice(0, 200),
        body: input.body?.slice(0, 2000) ?? null,
        link: input.link ?? null,
        actions: input.actions?.slice(0, 2) ?? null,
        severity: input.severity ?? "info",
        tag: input.tag ?? null,
      };

      let id: string;
      let collapsed = false;
      // 같은 tag의 읽지 않은 알림이 있으면 새로 만들지 않고 갱신한다 (T1.58)
      const existing =
        values.tag === null
          ? undefined
          : await db.query.notifications.findFirst({
              where: and(
                eq(schema.notifications.tag, values.tag),
                isNull(schema.notifications.readAt),
              ),
            });
      if (existing !== undefined) {
        await db
          .update(schema.notifications)
          .set({ ...values, count: sql`${schema.notifications.count} + 1`, updatedAt: sql`now()` })
          .where(eq(schema.notifications.id, existing.id));
        id = existing.id;
        collapsed = true;
      } else {
        const [row] = await db
          .insert(schema.notifications)
          .values(values)
          .returning({ id: schema.notifications.id });
        if (row === undefined) throw new Error("notification insert failed");
        id = row.id;
      }

      await deps.jobs.enqueue(DELIVER_JOB, {
        id,
        ...(opts.channel === undefined ? {} : { channel: opts.channel }),
      });
      return { id, collapsed };
    },

    deliver: async (id, channelOverride) => {
      const row = await db.query.notifications.findFirst({
        where: eq(schema.notifications.id, id),
      });
      if (row === undefined) return { toast: false, push: false, pushSent: 0, pushRemoved: 0 };
      const channel =
        channelOverride ??
        (categories.has(row.category) ? (await prefOf(row.category)).channel : "auto");
      const plan = planDelivery(
        channel,
        channelOverride === undefined && (await deps.alwaysBoth()),
        bus.hasActiveClient(),
      );
      const item = toItem(row);

      // 알림 센터 갱신을 위해 SSE에는 항상 보낸다. toast 플래그로 토스트 표시 여부를 알린다.
      bus.broadcast({ event: "notification", data: { notification: item, toast: plan.toast } });

      let pushSent = 0;
      let pushRemoved = 0;
      if (plan.push) {
        const subs = await db.select().from(schema.pushSubscriptions);
        const payload = JSON.stringify({
          id: item.id,
          category: item.category,
          title: item.title,
          body: item.body,
          link: item.link,
          tag: item.tag,
          actions: item.actions,
          severity: item.severity,
          count: item.count,
        });
        const urgency =
          item.severity === "error" || item.severity === "warning" ? "high" : "normal";
        const topic = pushTopic(item.tag);
        await Promise.all(
          subs.map(async (s) => {
            try {
              const res = await deps.push.send(
                { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
                payload,
                { TTL: 24 * 3600, urgency, ...(topic === undefined ? {} : { topic }) },
              );
              if (res.statusCode === 404 || res.statusCode === 410) {
                // 만료된 구독은 자동 정리 (T1.56)
                await db
                  .delete(schema.pushSubscriptions)
                  .where(eq(schema.pushSubscriptions.id, s.id));
                pushRemoved++;
              } else if (res.statusCode >= 200 && res.statusCode < 300) {
                await db
                  .update(schema.pushSubscriptions)
                  .set({ lastSuccessAt: sql`now()` })
                  .where(eq(schema.pushSubscriptions.id, s.id));
                pushSent++;
              } else {
                logger.warn({ statusCode: res.statusCode, subscription: s.id }, "push rejected");
                await db
                  .update(schema.pushSubscriptions)
                  .set({ lastFailureAt: sql`now()` })
                  .where(eq(schema.pushSubscriptions.id, s.id));
              }
            } catch (err) {
              logger.warn({ err, subscription: s.id }, "push send failed");
              await db
                .update(schema.pushSubscriptions)
                .set({ lastFailureAt: sql`now()` })
                .where(eq(schema.pushSubscriptions.id, s.id));
            }
          }),
        );
      }
      return { ...plan, pushSent, pushRemoved };
    },

    list: async ({ unreadOnly, category, cursor, limit }) => {
      const conds = [];
      if (unreadOnly) conds.push(isNull(schema.notifications.readAt));
      if (category !== undefined) conds.push(eq(schema.notifications.category, category));
      if (cursor !== undefined) {
        const [ts, cid] = cursor.split("|");
        if (ts !== undefined && cid !== undefined) {
          const d = new Date(ts);
          if (Number.isNaN(d.getTime()) || !UUID.test(cid)) {
            throw new AppError(ErrorCode.BadRequest, "잘못된 커서입니다");
          }
          // 행 비교라야 (updated_at desc, id desc) 인덱스를 범위 조건으로 탄다
          conds.push(
            sql`(${schema.notifications.updatedAt}, ${schema.notifications.id}) < (${d.toISOString()}::timestamptz, ${cid}::uuid)`,
          );
        }
      }
      const rows = await db
        .select()
        .from(schema.notifications)
        .where(conds.length === 0 ? undefined : and(...conds))
        .orderBy(desc(schema.notifications.updatedAt), desc(schema.notifications.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      const [unread] = await db
        .select({ n: count() })
        .from(schema.notifications)
        .where(isNull(schema.notifications.readAt));
      const last = page.at(-1);
      return {
        items: page.map(toItem),
        unreadCount: unread?.n ?? 0,
        nextCursor:
          rows.length > limit && last !== undefined
            ? `${last.updatedAt.toISOString()}|${last.id}`
            : null,
      };
    },

    markRead: async (id) => {
      const res = await db
        .update(schema.notifications)
        .set({ readAt: sql`now()` })
        .where(and(eq(schema.notifications.id, id), isNull(schema.notifications.readAt)))
        .returning({ id: schema.notifications.id });
      bus.broadcast({ event: "changed", data: {} });
      return res.length > 0;
    },
    markAllRead: async () => {
      const res = await db
        .update(schema.notifications)
        .set({ readAt: sql`now()` })
        .where(isNull(schema.notifications.readAt))
        .returning({ id: schema.notifications.id });
      bus.broadcast({ event: "changed", data: {} });
      return res.length;
    },
    remove: async (id) => {
      const res = await db
        .delete(schema.notifications)
        .where(eq(schema.notifications.id, id))
        .returning({ id: schema.notifications.id });
      bus.broadcast({ event: "changed", data: {} });
      return res.length > 0;
    },
    removeRead: async () => {
      const res = await db
        .delete(schema.notifications)
        .where(sql`${schema.notifications.readAt} is not null`)
        .returning({ id: schema.notifications.id });
      bus.broadcast({ event: "changed", data: {} });
      return res.length;
    },

    getPrefs: async (alwaysBoth) => {
      const rows = await db.select().from(schema.notificationPrefs);
      const byId = new Map(rows.map((r) => [r.category, r]));
      return {
        alwaysBoth,
        categories: [...categories.values()].map((c) => {
          const r = byId.get(c.id);
          return {
            id: c.id,
            name: c.name,
            moduleId: c.moduleId,
            moduleName: c.moduleName,
            description: c.description ?? null,
            enabled: r?.enabled ?? c.defaultEnabled,
            channel: toChannel(r?.channel, c.defaultChannel),
            defaultEnabled: c.defaultEnabled,
            defaultChannel: c.defaultChannel,
          };
        }),
      };
    },
    setPref: async (category, enabled, channel) => {
      if (!categories.has(category))
        throw new AppError(ErrorCode.NotFound, "알 수 없는 알림 카테고리입니다");
      await db
        .insert(schema.notificationPrefs)
        .values({ category, enabled, channel })
        .onConflictDoUpdate({
          target: schema.notificationPrefs.category,
          set: { enabled, channel, updatedAt: sql`now()` },
        });
    },

    registerActionHandler: (category, fn) => {
      actionHandlers.set(category, fn);
    },
    runAction: async (id, actionId) => {
      const row = await db.query.notifications.findFirst({
        where: eq(schema.notifications.id, id),
      });
      if (row === undefined) throw new AppError(ErrorCode.NotFound, "알림을 찾을 수 없습니다");
      if (!(row.actions ?? []).some((a) => a.id === actionId))
        throw new AppError(ErrorCode.BadRequest, "알 수 없는 액션입니다");
      const handler = actionHandlers.get(row.category);
      if (handler !== undefined) await handler(id, actionId, { tag: row.tag, link: row.link });
      await service.markRead(id);
    },
  };

  return service;
}
