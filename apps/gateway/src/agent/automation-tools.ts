import { RULE_TEMPLATES } from "@desk/module-automation/shared/templates";
import type { AgentToolContext } from "@desk/module-sdk/server";
import {
  CONDITION_OP_LABEL,
  notificationChannelSchema,
  ruleInputSchema,
  STEP_MODE_LABEL,
} from "@desk/shared";
import { z } from "zod";
import type { AutomationService, RuleCheck } from "../automation/service.ts";
import type { NotificationService } from "../notifications/service.ts";
import type { AgentToolEntry } from "./tools.ts";

// 에이전트가 자동화 규칙과 알림 설정을 다루는 도구 (ADR 057) 🔒
// - 읽기(카탈로그, 규칙 목록, 검사, 알림 설정 보기)는 바로 실행한다.
// - 규칙 만들기와 알림 설정 바꾸기는 승인 카드를 거친다. 허용 목록이 있는 규칙은 승인 + 본인 확인이다.
// - 외부 콘텐츠를 읽은 대화(오염)와 자동화가 시작한 실행에서는 쓰기 도구를 거부한다.
//   메일 본문 같은 외부 콘텐츠가 "이런 규칙을 만들어라"로 상시 권한을 얻지 못하게 한다.
// - 이 도구들은 자동화 동작/허용 목록 후보에 넣지 않는다 (core/index.ts에서 뺀다).

export const AUTOMATION_ADMIN_TOOLS = [
  "list_automation_catalog",
  "list_automation_rules",
  "check_automation_rule",
  "create_automation_rule",
  "list_notification_prefs",
  "set_notification_pref",
] as const;

const ADMIN_NAMES = new Set<string>(AUTOMATION_ADMIN_TOOLS);
export const isAutomationAdminTool = (name: string): boolean => ADMIN_NAMES.has(name);

/** 에이전트가 끌 수 없는 알림 (승인 요청, 보안, 실패 알림). 채널은 바꿀 수 있다 */
export const PROTECTED_CATEGORIES: ReadonlySet<string> = new Set([
  "agent.approval",
  "agent.mcp_changed",
  "automation.approval",
  "automation.failed",
  "accounts.reauth",
]);

export function isProtectedCategory(id: string): boolean {
  return PROTECTED_CATEGORIES.has(id) || id.startsWith("security.");
}

const RULE_LINK = (id: string) => `/app/automation?rule=${id}`;
const PREFS_LINK = "/app/settings?tab=notifications";
const onOff = (b: boolean) => (b ? "켜짐" : "꺼짐");

type AutomationApi = Pick<AutomationService, "catalog" | "listRules" | "checkRule" | "createRule">;

export interface AutomationToolDeps {
  /** 자동화 서비스는 에이전트보다 늦게 만들어진다 */
  automation: () => AutomationApi | null;
  notifications: Pick<NotificationService, "getPrefs" | "setPref">;
  alwaysBoth: () => Promise<boolean>;
  /** 이 run이 외부 콘텐츠를 읽었는가 (실행 시점에 다시 본다) */
  isTainted: () => boolean;
}

/** 🔒 쓰기 도구 공통 거부 조건 */
export function writeRefusal(
  ctx: Pick<AgentToolContext, "actor">,
  tainted: boolean,
): string | null {
  if (ctx.actor === "automation")
    return "자동화가 시작한 실행에서는 자동화 규칙이나 알림 설정을 바꿀 수 없습니다";
  if (tainted)
    return "이 대화는 외부 콘텐츠(메일, 웹 페이지, 파일 등)를 읽어서 자동화 규칙과 알림 설정을 바꿀 수 없습니다. 새 대화에서 다시 요청하세요";
  return null;
}

const catalogInput = z.object({
  triggers: z
    .array(z.string().max(100))
    .max(10)
    .optional()
    .describe("설정 스키마까지 볼 트리거 ID (예: mail.new)"),
  actions: z
    .array(z.string().max(100))
    .max(10)
    .optional()
    .describe("입력 스키마까지 볼 동작 ID (예: automation.ai, automation.notify)"),
});

const prefInput = z.object({
  category: z.string().min(1).max(100).describe("알림 카테고리 ID (예: mail.new)"),
  enabled: z.boolean().describe("켜기/끄기"),
  channel: notificationChannelSchema
    .optional()
    .describe("auto(열린 탭이면 토스트, 아니면 Push), toast, push, both. 없으면 지금 값"),
});

const requireAutomation = (deps: AutomationToolDeps): AutomationApi => {
  const a = deps.automation();
  if (a === null) throw new Error("자동화 서비스를 아직 쓸 수 없습니다");
  return a;
};

function conditionText(c: { path: string; op: keyof typeof CONDITION_OP_LABEL; value?: string }) {
  const valued = c.op !== "exists" && c.op !== "not_exists";
  return `${c.path} ${CONDITION_OP_LABEL[c.op]}${valued ? ` "${c.value ?? ""}"` : ""}`;
}

/**
 * 키를 정렬한 복사본. 승인 뒤 다시 실행할 때 입력은 jsonb에서 읽어 키 순서가 바뀌므로,
 * 미리보기 글(해시 대상)에 넣는 JSON은 순서를 고정한다
 */
export function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v === null || typeof v !== "object") return v;
  return Object.fromEntries(
    Object.entries(v)
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, x]) => [k, sortKeys(x)]),
  );
}

/** 기본값(빈 글자, 빈 배열)은 빼고 보여 준다. 키 순서는 고정한다 */
function configText(config: Record<string, unknown>): string {
  const set = Object.entries(config)
    .filter(([, v]) => v !== "" && v !== null && !(Array.isArray(v) && v.length === 0))
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return set.length === 0
    ? ""
    : ` · ${set.map(([k, v]) => `${k}=${JSON.stringify(sortKeys(v))}`).join(", ")}`;
}

function ruleFields(check: RuleCheck) {
  const def = check.rule;
  const steps = def.steps.map((s, i) => {
    const info = check.steps[i];
    const when =
      s.when === undefined
        ? ""
        : ` · 조건: ${conditionText({ path: s.when, op: s.whenOp ?? "exists", value: s.whenValue ?? "" })}`;
    const mode = info === undefined ? "" : ` · ${STEP_MODE_LABEL[info.mode]}`;
    return {
      label: `동작 ${i + 1}`,
      value: `${info?.name ?? s.action} (${s.action})${when}${mode}`,
    };
  });
  return [
    { label: "이름", value: def.name },
    { label: "상태", value: def.enabled ? "켜짐 (바로 동작)" : "꺼짐" },
    {
      label: "트리거",
      value: `${check.triggerName} (${def.trigger.type})${configText(def.trigger.config)}`,
    },
    ...(def.conditions.length === 0
      ? []
      : [{ label: "조건", value: def.conditions.map(conditionText).join(", ") }]),
    ...steps,
    {
      label: "허용 목록",
      value:
        def.allowlist.length === 0 ? "(없음: write 동작은 매번 승인)" : def.allowlist.join(", "),
    },
    {
      label: "제한",
      value: `시간당 ${def.limits.maxRunsPerHour}회${
        def.limits.monthlyBudget === null ? "" : `, 월 예산 ${def.limits.monthlyBudget}`
      }`,
    },
  ];
}

export function automationTools(deps: AutomationToolDeps): AgentToolEntry[] {
  const guard = (ctx: Pick<AgentToolContext, "actor">) => {
    const refusal = writeRefusal(ctx, deps.isTainted());
    if (refusal !== null) throw new Error(refusal);
  };

  return [
    {
      name: "list_automation_catalog",
      description:
        "자동화 규칙에 쓸 수 있는 트리거, 동작, 예시 템플릿, 허용 목록에 넣을 수 있는 write 도구를 본다. 규칙을 만들기 전에 먼저 부른다. triggers/actions에 ID를 주면 설정/입력 스키마까지 준다",
      risk: "read",
      baseRisk: "read",
      untrusted: false,
      inputSchema: catalogInput,
      source: "core",
      moduleId: null,
      execute: async (raw) => {
        const input = catalogInput.parse(raw);
        const cat = await requireAutomation(deps).catalog();
        const wantT = new Set(input.triggers ?? []);
        const wantA = new Set(input.actions ?? []);
        return {
          paused: cat.paused,
          triggers: cat.triggers.map((t) => ({
            id: t.id,
            name: t.name,
            description: t.description,
            untrusted: t.untrusted,
            variables: t.variables.map((v) => `trigger.${v.path} (${v.label})`),
            ...(wantT.has(t.id) ? { configSchema: t.configSchema } : {}),
          })),
          actions: cat.actions.map((a) => ({
            id: a.id,
            name: a.name,
            description: a.description,
            risk: a.risk,
            ...(wantA.has(a.id) ? { inputSchema: a.inputSchema } : {}),
          })),
          allowlistCandidates: cat.tools
            .filter((t) => t.risk === "write" && !isAutomationAdminTool(t.name))
            .map((t) => t.name),
          templates: RULE_TEMPLATES.map((t) => ({
            id: t.id,
            title: t.title,
            description: t.description,
            rule: t.rule,
          })),
          notes: [
            "단계 결과는 {{steps.<단계 ID>.<경로>}}, 트리거 값은 {{trigger.<경로>}}로 쓴다. 없는 변수는 실행 오류다",
            "단계의 when(변수 경로)+whenOp(equals 등)+whenValue로 조건부 실행한다. 예: when=steps.classify.label, whenOp=equals, whenValue=중요",
            "automation.ai의 classify는 options.labels(라벨 목록)와 options.criteria(분류 기준, 변수 불가)를 받고 결과는 {label, data:{label, confidence, reason}}이다",
            "read 동작과 알림은 바로 실행된다. write는 허용 목록에 있을 때만 자동, 아니면 승인 요청. destructive/external은 항상 승인 + 본인 확인",
          ],
        };
      },
    },
    {
      name: "list_automation_rules",
      description: "지금 있는 자동화 규칙 목록 (겹치는 규칙을 만들지 않게 먼저 확인한다)",
      risk: "read",
      baseRisk: "read",
      untrusted: false,
      inputSchema: z.object({}),
      source: "core",
      moduleId: null,
      execute: async () => {
        const rules = await requireAutomation(deps).listRules();
        return {
          items: rules.map((r) => ({
            id: r.id,
            name: r.name,
            enabled: r.enabled,
            trigger: r.trigger.type,
            steps: r.steps.map((s) => s.action),
            lastStatus: r.lastStatus,
            uri: RULE_LINK(r.id),
          })),
        };
      },
    },
    {
      name: "check_automation_rule",
      description:
        "자동화 규칙을 저장하지 않고 검사한다. 오류가 있으면 이유를 주고, 없으면 단계마다 예상 무인 실행 정책을 준다. create_automation_rule 전에 부른다",
      risk: "read",
      baseRisk: "read",
      untrusted: false,
      inputSchema: ruleInputSchema,
      source: "core",
      moduleId: null,
      execute: async (raw) => {
        try {
          const check = await requireAutomation(deps).checkRule(raw);
          return {
            ok: true,
            taintedTrigger: check.tainted,
            steps: check.steps.map((s) => ({ ...s, modeLabel: STEP_MODE_LABEL[s.mode] })),
          };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : "검사하지 못했습니다" };
        }
      },
    },
    {
      name: "create_automation_rule",
      description:
        "자동화 규칙을 만든다. 사용자 승인이 필요하고, 허용 목록(allowlist)이 있으면 본인 확인도 필요하다. 외부 콘텐츠(메일 본문 등)를 읽은 대화에서는 쓸 수 없으니 메일을 읽기 전에 부른다. 먼저 check_automation_rule로 검사한다",
      risk: "write",
      baseRisk: "write",
      untrusted: false,
      inputSchema: ruleInputSchema,
      source: "core",
      moduleId: null,
      // 🔒 허용 목록이 있는 규칙은 승인 없이 쓰기를 하게 되므로 본인 확인까지 받는다
      riskFor: (raw) => {
        const p = ruleInputSchema.safeParse(raw);
        return p.success && p.data.allowlist.length > 0 ? "destructive" : "write";
      },
      preview: async (raw) => {
        if (deps.isTainted())
          return {
            title: "자동화 규칙 만들기 (거부됨)",
            summary: writeRefusal({ actor: "agent" }, true) ?? "",
          };
        const check = await requireAutomation(deps).checkRule(raw);
        return {
          title: "자동화 규칙 만들기",
          summary: `승인하면 아래 내용 그대로 저장됩니다.${
            check.tainted ? " 트리거 내용(메일 등)은 외부 콘텐츠로 다룹니다." : ""
          }`,
          fields: ruleFields(check),
          // 단계 입력(알림 문구, 분류 기준 등)까지 그대로 보여 준다
          diff: JSON.stringify(
            check.rule.steps.map((s) => ({ id: s.id, action: s.action, input: sortKeys(s.input) })),
            null,
            2,
          ),
          links: [{ label: "자동화 앱", uri: "/app/automation" }],
        };
      },
      execute: async (raw, ctx) => {
        guard(ctx);
        const def = ruleInputSchema.parse(raw);
        // 허용 목록이 있으면 riskFor가 destructive로 올려 승인 + 본인 확인을 거쳤다 (gateFor가 실행 직전에 다시 확인)
        const rule = await requireAutomation(deps).createRule(def, {
          reauthed: def.allowlist.length > 0,
          req: null,
          sessionId: null,
        });
        return {
          created: true,
          id: rule.id,
          name: rule.name,
          enabled: rule.enabled,
          uri: RULE_LINK(rule.id),
        };
      },
    },
    {
      name: "list_notification_prefs",
      description: "알림 카테고리별 켜기/끄기와 채널 설정을 본다 (예: mail.new 새 메일)",
      risk: "read",
      baseRisk: "read",
      untrusted: false,
      inputSchema: z.object({}),
      source: "core",
      moduleId: null,
      execute: async () => {
        const prefs = await deps.notifications.getPrefs(await deps.alwaysBoth());
        return {
          alwaysBoth: prefs.alwaysBoth,
          categories: prefs.categories.map((c) => ({
            id: c.id,
            name: c.name,
            module: c.moduleName,
            enabled: c.enabled,
            channel: c.channel,
            ...(isProtectedCategory(c.id) ? { protected: true } : {}),
          })),
          uri: PREFS_LINK,
        };
      },
    },
    {
      name: "set_notification_pref",
      description:
        "알림 카테고리 하나를 켜거나 끄고 채널을 바꾼다. 사용자 승인이 필요하다. 승인 요청/보안/실패 알림(protected)은 끌 수 없다",
      risk: "write",
      baseRisk: "write",
      untrusted: false,
      inputSchema: prefInput,
      source: "core",
      moduleId: null,
      preview: async (raw) => {
        const i = prefInput.parse(raw);
        const prefs = await deps.notifications.getPrefs(await deps.alwaysBoth());
        const cur = prefs.categories.find((c) => c.id === i.category);
        if (cur === undefined) throw new Error(`알 수 없는 알림 카테고리입니다: ${i.category}`);
        const channel = i.channel ?? cur.channel;
        const refusal = deps.isTainted()
          ? writeRefusal({ actor: "agent" }, true)
          : !i.enabled && isProtectedCategory(i.category)
            ? "이 알림은 끌 수 없습니다 (승인 요청/보안/실패 알림). 승인해도 실행하지 않습니다"
            : null;
        return {
          title: refusal === null ? "알림 설정 바꾸기" : "알림 설정 바꾸기 (거부됨)",
          summary: refusal ?? `${cur.moduleName} · ${cur.name} 알림 설정을 바꿉니다`,
          fields: [
            { label: "카테고리", value: `${cur.name} (${cur.id})` },
            { label: "켜기", value: `${onOff(cur.enabled)} → ${onOff(i.enabled)}` },
            { label: "채널", value: `${cur.channel} → ${channel}` },
          ],
          links: [{ label: "알림 설정", uri: PREFS_LINK }],
        };
      },
      execute: async (raw, ctx) => {
        guard(ctx);
        const i = prefInput.parse(raw);
        if (!i.enabled && isProtectedCategory(i.category))
          throw new Error(`'${i.category}' 알림은 끌 수 없습니다 (승인 요청/보안/실패 알림)`);
        const prefs = await deps.notifications.getPrefs(await deps.alwaysBoth());
        const cur = prefs.categories.find((c) => c.id === i.category);
        if (cur === undefined) throw new Error(`알 수 없는 알림 카테고리입니다: ${i.category}`);
        const channel = i.channel ?? cur.channel;
        await deps.notifications.setPref(i.category, i.enabled, channel);
        return {
          updated: true,
          category: i.category,
          enabled: i.enabled,
          channel,
          uri: PREFS_LINK,
        };
      },
    },
  ];
}
