import { and, eq, schema, sql, type Database } from "@desk/db";
import type { ModuleSettingsDef } from "@desk/module-sdk";
import { AppError, ErrorCode, type SettingsResponse } from "@desk/shared";
import type { RequestInfo } from "../context.ts";
import type { SecretStore } from "./secrets.ts";

// 설정 서비스 (T1.38~T1.40, SPEC 5.3).
// - system 범위는 device_id = '', device 범위는 브라우저가 만든 기기 ID별로 저장한다.
// - settings.secrets에 적힌 필드는 settings 테이블에 넣지 않고 secrets 테이블에 암호화해 둔다.

export interface SettingsEntry {
  moduleId: string;
  def: ModuleSettingsDef;
  /** 저장 직후 호출 (system 범위만) */
  onChange?: (values: Record<string, unknown>) => Promise<void>;
  /** gateway 내부 모듈 전용 추가 검증. 문제가 있으면 메시지를 돌려준다 */
  validate?: (values: Record<string, unknown>, req: RequestInfo | null) => string | null;
}

export interface SettingsService {
  register: (entry: SettingsEntry) => void;
  setValidator: (moduleId: string, fn: NonNullable<SettingsEntry["validate"]>) => void;
  has: (moduleId: string) => boolean;
  scopeOf: (moduleId: string) => "system" | "device";
  /** 기본값이 적용된 값 (시크릿 제외) */
  getValues: (moduleId: string, deviceId?: string) => Promise<Record<string, unknown>>;
  getResponse: (moduleId: string, deviceId?: string) => Promise<SettingsResponse>;
  save: (
    moduleId: string,
    input: Record<string, unknown>,
    opts: { deviceId?: string; req?: RequestInfo | null },
  ) => Promise<SettingsResponse>;
  getSecret: (moduleId: string, field: string) => Promise<string | null>;
  /** 시스템 범위 값이 바뀌면 호출되는 내부 구독 (IP allowlist 갱신 등) */
  subscribe: (moduleId: string, fn: (values: Record<string, unknown>) => void) => void;
}

export const secretKeyOf = (moduleId: string, field: string) => `settings:${moduleId}:${field}`;

export function createSettingsService(db: Database, secrets: SecretStore): SettingsService {
  const entries = new Map<string, SettingsEntry>();
  const listeners = new Map<string, Array<(v: Record<string, unknown>) => void>>();
  const cache = new Map<string, Record<string, unknown>>();

  const entryOf = (moduleId: string): SettingsEntry => {
    const e = entries.get(moduleId);
    if (e === undefined) throw new AppError(ErrorCode.NotFound, "설정이 없는 모듈입니다");
    return e;
  };

  const rowKey = (e: SettingsEntry, deviceId: string | undefined) => {
    if (e.def.scope === "device") {
      if (deviceId === undefined) throw new AppError(ErrorCode.BadRequest, "기기 ID가 필요합니다");
      return { scope: "device", deviceId };
    }
    return { scope: "system", deviceId: "" };
  };

  const secretFields = (e: SettingsEntry) => new Set(e.def.secrets ?? []);

  const stripSecrets = (e: SettingsEntry, v: Record<string, unknown>) => {
    const s = secretFields(e);
    return Object.fromEntries(Object.entries(v).filter(([k]) => !s.has(k)));
  };

  const parseStored = (e: SettingsEntry, stored: Record<string, unknown>) => {
    const res = e.def.schema.safeParse(stored);
    if (res.success) return res.data;
    // 스키마가 바뀌어 예전 값이 맞지 않으면 필드별로 살리고 나머지는 기본값을 쓴다.
    const fallback: Record<string, unknown> = {};
    for (const [k, field] of Object.entries(e.def.schema.shape)) {
      const r = field.safeParse(stored[k]);
      if (r.success) fallback[k] = r.data;
    }
    const again = e.def.schema.safeParse(fallback);
    return again.success ? again.data : fallback;
  };

  const loadRaw = async (e: SettingsEntry, deviceId: string | undefined) => {
    const key = rowKey(e, deviceId);
    const cacheKey = `${key.scope}:${key.deviceId}:${e.moduleId}`;
    const hit = cache.get(cacheKey);
    if (hit !== undefined) return hit;
    const row = await db.query.settings.findFirst({
      where: and(
        eq(schema.settings.scope, key.scope),
        eq(schema.settings.deviceId, key.deviceId),
        eq(schema.settings.moduleId, e.moduleId),
      ),
    });
    const value = row?.value ?? {};
    cache.set(cacheKey, value);
    return value;
  };

  const getValues = async (moduleId: string, deviceId?: string) => {
    const e = entryOf(moduleId);
    const raw = await loadRaw(e, deviceId);
    // 시크릿 필드가 필수인 스키마도 파싱되도록 자리만 채우고 결과에서 뺀다.
    const withPlaceholders = { ...raw };
    for (const f of secretFields(e)) withPlaceholders[f] = undefined;
    return stripSecrets(e, parseStored(e, withPlaceholders));
  };

  const secretStatus = async (e: SettingsEntry) => {
    const out: Record<string, boolean> = {};
    const fields = [...secretFields(e)];
    if (fields.length === 0) return out;
    const keys = new Set(await secrets.listKeys(`settings:${e.moduleId}:`));
    for (const f of fields) out[f] = keys.has(secretKeyOf(e.moduleId, f));
    return out;
  };

  const getResponse = async (moduleId: string, deviceId?: string): Promise<SettingsResponse> => {
    const e = entryOf(moduleId);
    return {
      moduleId,
      scope: e.def.scope,
      values: await getValues(moduleId, deviceId),
      secrets: await secretStatus(e),
    };
  };

  return {
    register: (entry) => {
      if (entries.has(entry.moduleId)) throw new Error(`설정 중복 등록: ${entry.moduleId}`);
      entries.set(entry.moduleId, entry);
    },
    setValidator: (moduleId, fn) => {
      entryOf(moduleId).validate = fn;
    },
    has: (moduleId) => entries.has(moduleId),
    scopeOf: (moduleId) => entryOf(moduleId).def.scope,
    getValues,
    getResponse,
    save: async (moduleId, input, opts) => {
      const e = entryOf(moduleId);
      const key = rowKey(e, opts.deviceId);
      const sFields = secretFields(e);

      // 시크릿: 문자열이면 교체, null이면 삭제, 없으면 유지
      const secretUpdates = new Map<string, string | null>();
      for (const f of sFields) {
        if (!(f in input)) continue;
        const v = input[f];
        if (v === null || v === "") secretUpdates.set(f, null);
        else if (typeof v === "string") secretUpdates.set(f, v);
        else throw new AppError(ErrorCode.ValidationFailed, `${f}: 문자열이어야 합니다`);
      }

      const candidate: Record<string, unknown> = stripSecrets(e, input);
      for (const f of sFields) {
        const update = secretUpdates.get(f);
        candidate[f] =
          update !== undefined
            ? (update ?? undefined)
            : ((await secrets.get(secretKeyOf(moduleId, f))) ?? undefined);
      }
      const parsed = e.def.schema.safeParse(candidate);
      if (!parsed.success) {
        const msg = parsed.error.issues
          .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; ");
        throw new AppError(ErrorCode.ValidationFailed, msg);
      }
      const values = stripSecrets(e, parsed.data);
      const problem = e.validate?.(values, opts.req ?? null);
      if (problem !== undefined && problem !== null)
        throw new AppError(ErrorCode.ValidationFailed, problem);

      await db
        .insert(schema.settings)
        .values({ scope: key.scope, deviceId: key.deviceId, moduleId, value: values })
        .onConflictDoUpdate({
          target: [schema.settings.scope, schema.settings.deviceId, schema.settings.moduleId],
          set: { value: values, updatedAt: sql`now()` },
        });
      for (const [f, v] of secretUpdates) {
        if (v === null) await secrets.delete(secretKeyOf(moduleId, f));
        else await secrets.set(secretKeyOf(moduleId, f), v);
      }
      cache.set(`${key.scope}:${key.deviceId}:${moduleId}`, values);

      if (key.scope === "system") {
        for (const fn of listeners.get(moduleId) ?? []) fn(values);
        await e.onChange?.(values);
      }
      return getResponse(moduleId, opts.deviceId);
    },
    getSecret: async (moduleId, field) => {
      const e = entryOf(moduleId);
      if (!secretFields(e).has(field))
        throw new AppError(ErrorCode.NotFound, "시크릿 필드가 아닙니다");
      return secrets.get(secretKeyOf(moduleId, field));
    },
    subscribe: (moduleId, fn) => {
      listeners.set(moduleId, [...(listeners.get(moduleId) ?? []), fn]);
    },
  };
}
