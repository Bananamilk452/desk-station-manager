import {
  ruleInputSchema,
  type AutomationCatalog,
  type AutomationRule,
  type NotificationPrefs,
  type RuleDef,
} from "@desk/shared";
import { describe, expect, it } from "vitest";
import type { MutationContext, RuleCheck } from "../automation/service.ts";
import {
  AUTOMATION_ADMIN_TOOLS,
  automationTools,
  isAutomationAdminTool,
  isProtectedCategory,
  TAINTED_WARNING,
  writeRefusal,
  type AutomationToolDeps,
} from "./automation-tools.ts";
import { previewHash } from "./policy.ts";

// 🔒 에이전트의 자동화 규칙/알림 설정 도구 (ADR 057)

const signal = new AbortController().signal;

const RULE = {
  name: "중요한 메일만 알림",
  trigger: { type: "mail.new", config: {} },
  steps: [
    {
      id: "classify",
      action: "automation.ai",
      input: {
        action: "classify",
        target: { kind: "mail", id: "{{trigger.mail.id}}" },
        options: { labels: ["중요", "일반"] },
      },
    },
    {
      id: "notify",
      action: "automation.notify",
      when: "steps.classify.label",
      whenOp: "equals",
      whenValue: "중요",
      input: { title: "중요 메일: {{trigger.mail.from}}" },
    },
  ],
};

function ruleOut(def: RuleDef): AutomationRule {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    ...def,
    consecutiveFailures: 0,
    disabledReason: null,
    lastRunAt: null,
    lastStatus: null,
    monthCost: 0,
    webhook: null,
    nextRuns: [],
    createdAt: "2026-12-09T00:00:00.000Z",
    updatedAt: "2026-12-09T00:00:00.000Z",
  };
}

const catalog: AutomationCatalog = {
  triggers: [
    {
      id: "mail.new",
      moduleId: "mail",
      name: "새 메일",
      description: null,
      untrusted: true,
      configSchema: { type: "object" },
      variables: [{ path: "mail.id", label: "메일 ID" }],
      samples: true,
    },
  ],
  actions: [
    {
      id: "automation.notify",
      moduleId: "automation",
      name: "알림 보내기",
      description: null,
      tool: null,
      risk: null,
      inputSchema: { type: "object", title: "notify" },
    },
  ],
  tools: [
    { name: "create_note", description: "", risk: "write", source: "notes" },
    { name: "read_note", description: "", risk: "read", source: "notes" },
    { name: "create_automation_rule", description: "", risk: "write", source: "core" },
  ],
  paused: false,
};

const prefs = (): NotificationPrefs => ({
  alwaysBoth: false,
  categories: [
    {
      id: "mail.new",
      name: "새 메일",
      moduleId: "mail",
      moduleName: "메일",
      description: null,
      enabled: true,
      channel: "auto",
      defaultEnabled: true,
      defaultChannel: "auto",
    },
    {
      id: "agent.approval",
      name: "에이전트 승인 요청",
      moduleId: "agent",
      moduleName: "에이전트",
      description: null,
      enabled: true,
      channel: "both",
      defaultEnabled: true,
      defaultChannel: "both",
    },
  ],
});

function setup(opts: { tainted?: boolean } = {}) {
  const created: Array<{ def: RuleDef; m: MutationContext }> = [];
  const prefCalls: Array<[string, boolean, string]> = [];
  let tainted = opts.tainted ?? false;
  const deps: AutomationToolDeps = {
    automation: () => ({
      catalog: () => Promise.resolve(catalog),
      listRules: () => Promise.resolve([]),
      checkRule: (input): Promise<RuleCheck> => {
        const rule = ruleInputSchema.parse(input);
        if (rule.trigger.type !== "mail.new")
          return Promise.reject(new Error(`알 수 없는 트리거입니다: ${rule.trigger.type}`));
        return Promise.resolve({
          rule,
          triggerName: "새 메일",
          tainted: true,
          steps: rule.steps.map((s) => ({
            id: s.id,
            action: s.action,
            name: s.id,
            risk: null,
            mode: "auto",
          })),
        });
      },
      createRule: (input, m) => {
        const def = ruleInputSchema.parse(input);
        created.push({ def, m });
        return Promise.resolve(ruleOut(def));
      },
    }),
    notifications: {
      getPrefs: () => Promise.resolve(prefs()),
      setPref: (c, e, ch) => {
        prefCalls.push([c, e, ch]);
        return Promise.resolve();
      },
    },
    alwaysBoth: () => Promise.resolve(false),
    isTainted: () => tainted,
  };
  const tools = automationTools(deps);
  const tool = (name: string) => {
    const t = tools.find((x) => x.name === name);
    if (t === undefined) throw new Error(`no tool ${name}`);
    return t;
  };
  return {
    tools,
    tool,
    created,
    prefCalls,
    taint: () => {
      tainted = true;
    },
  };
}

describe("automation admin tools", () => {
  it("도구 이름 목록과 실제 도구가 같고, 읽기 도구만 바로 실행된다", () => {
    const { tools } = setup();
    expect(tools.map((t) => t.name).toSorted()).toEqual([...AUTOMATION_ADMIN_TOOLS].toSorted());
    const risks = Object.fromEntries(tools.map((t) => [t.name, t.baseRisk]));
    expect(risks).toEqual({
      list_automation_catalog: "read",
      list_automation_rules: "read",
      check_automation_rule: "read",
      create_automation_rule: "write",
      list_notification_prefs: "read",
      set_notification_pref: "write",
    });
    expect(isAutomationAdminTool("create_automation_rule")).toBe(true);
    expect(isAutomationAdminTool("create_note")).toBe(false);
  });

  it("🔒 허용 목록이 있는 규칙은 destructive로 올려 승인 + 본인 확인을 받는다", async () => {
    const t = setup().tool("create_automation_rule");
    expect(await t.riskFor?.(RULE)).toBe("write");
    expect(await t.riskFor?.({ ...RULE, allowlist: ["create_note"] })).toBe("destructive");
  });

  it("규칙을 만들 때 허용 목록이 있을 때만 본인 확인을 거친 것으로 넘긴다", async () => {
    const s = setup();
    const out = (await s.tool("create_automation_rule").execute(RULE, { signal })) as Record<
      string,
      unknown
    >;
    expect(out).toMatchObject({
      created: true,
      uri: expect.stringMatching(/^\/app\/automation\?rule=/),
    });
    expect(s.created[0]?.m.reauthed).toBe(false);
    expect(s.created[0]?.def.steps[1]).toMatchObject({ whenOp: "equals", whenValue: "중요" });
    await s
      .tool("create_automation_rule")
      .execute({ ...RULE, allowlist: ["create_note"] }, { signal });
    expect(s.created[1]?.m.reauthed).toBe(true);
  });

  it("🔒 외부 콘텐츠를 읽은 대화에서도 거부하지 않고, 승인 카드에 경고를 붙인다 (ADR 058)", async () => {
    const s = setup();
    const clean = await s.tool("create_automation_rule").preview?.(RULE, { signal });
    expect(clean?.summary).not.toContain(TAINTED_WARNING);
    s.taint();
    const p = await s.tool("create_automation_rule").preview?.(RULE, { signal });
    expect(p?.title).toBe("자동화 규칙 만들기");
    expect(p?.summary?.startsWith(TAINTED_WARNING)).toBe(true);
    const pp = await s
      .tool("set_notification_pref")
      .preview?.({ category: "mail.new", enabled: false }, { signal });
    expect(pp?.title).toBe("알림 설정 바꾸기");
    expect(pp?.summary?.startsWith(TAINTED_WARNING)).toBe(true);
    // 승인을 받은 뒤 실행하면 그대로 바뀐다 (승인은 gateFor가 받는다: 둘 다 write)
    await s.tool("create_automation_rule").execute(RULE, { signal });
    await s
      .tool("set_notification_pref")
      .execute({ category: "mail.new", enabled: false }, { signal });
    expect(s.created).toHaveLength(1);
    expect(s.prefCalls).toEqual([["mail.new", false, "auto"]]);
  });

  it("🔒 자동화가 시작한 실행에서는 쓰기 도구를 거부한다", async () => {
    const s = setup();
    await expect(
      s.tool("create_automation_rule").execute(RULE, { signal, actor: "automation" }),
    ).rejects.toThrow(/자동화가 시작한/);
    await expect(
      s
        .tool("set_notification_pref")
        .execute({ category: "mail.new", enabled: false }, { signal, actor: "automation" }),
    ).rejects.toThrow(/자동화가 시작한/);
    expect(s.created).toHaveLength(0);
    expect(s.prefCalls).toHaveLength(0);
    expect(writeRefusal({ actor: "agent" })).toBeNull();
  });

  it("알림을 끄고, 채널을 주지 않으면 지금 채널을 유지한다", async () => {
    const s = setup();
    const p = await s
      .tool("set_notification_pref")
      .preview?.({ category: "mail.new", enabled: false }, { signal });
    const fields = Object.fromEntries((p?.fields ?? []).map((f) => [f.label, f.value]));
    expect(fields["켜기"]).toBe("켜짐 → 꺼짐");
    expect(fields["채널"]).toBe("auto → auto");
    await s
      .tool("set_notification_pref")
      .execute({ category: "mail.new", enabled: false }, { signal });
    expect(s.prefCalls).toEqual([["mail.new", false, "auto"]]);
    await expect(
      s.tool("set_notification_pref").execute({ category: "nope.x", enabled: true }, { signal }),
    ).rejects.toThrow(/알 수 없는/);
  });

  it("🔒 승인 요청/보안/실패 알림은 끌 수 없다 (채널은 바꿀 수 있다)", async () => {
    const s = setup();
    expect(isProtectedCategory("agent.approval")).toBe(true);
    expect(isProtectedCategory("automation.approval")).toBe(true);
    expect(isProtectedCategory("security.login_failed")).toBe(true);
    expect(isProtectedCategory("mail.new")).toBe(false);
    const p = await s
      .tool("set_notification_pref")
      .preview?.({ category: "agent.approval", enabled: false }, { signal });
    expect(p?.title).toContain("거부됨");
    await expect(
      s
        .tool("set_notification_pref")
        .execute({ category: "agent.approval", enabled: false }, { signal }),
    ).rejects.toThrow(/끌 수 없습니다/);
    expect(s.prefCalls).toHaveLength(0);
    await s
      .tool("set_notification_pref")
      .execute({ category: "agent.approval", enabled: true, channel: "push" }, { signal });
    expect(s.prefCalls).toEqual([["agent.approval", true, "push"]]);
  });

  it("카탈로그는 요청한 스키마만 주고, 이 도구들은 허용 목록 후보에서 뺀다", async () => {
    const s = setup();
    const plain = (await s.tool("list_automation_catalog").execute({}, { signal })) as {
      actions: Array<Record<string, unknown>>;
      allowlistCandidates: string[];
      templates: Array<{ id: string }>;
    };
    expect(plain.actions[0]?.["inputSchema"]).toBeUndefined();
    expect(plain.allowlistCandidates).toEqual(["create_note"]);
    expect(plain.templates.map((t) => t.id)).toContain("important-mail");
    const detailed = (await s
      .tool("list_automation_catalog")
      .execute({ actions: ["automation.notify"] }, { signal })) as typeof plain;
    expect(detailed.actions[0]?.["inputSchema"]).toEqual({ type: "object", title: "notify" });
  });

  it("검사는 저장하지 않고 오류 이유나 단계별 정책을 준다. 미리보기에 조건을 보여 준다", async () => {
    const s = setup();
    const bad = (await s
      .tool("check_automation_rule")
      .execute({ ...RULE, trigger: { type: "nope.thing", config: {} } }, { signal })) as Record<
      string,
      unknown
    >;
    expect(bad).toEqual({ ok: false, error: "알 수 없는 트리거입니다: nope.thing" });
    const good = (await s.tool("check_automation_rule").execute(RULE, { signal })) as Record<
      string,
      unknown
    >;
    expect(good["ok"]).toBe(true);
    expect(s.created).toHaveLength(0);
    const p = await s.tool("create_automation_rule").preview?.(RULE, { signal });
    const fields = Object.fromEntries((p?.fields ?? []).map((f) => [f.label, f.value]));
    expect(fields["동작 2"]).toContain('조건: steps.classify.label 같음 "중요"');
    expect(fields["상태"]).toBe("켜짐 (바로 동작)");
    expect(fields["트리거"]).toBe("새 메일 (mail.new)");
    // 단계 입력(알림 문구 등)도 승인 카드에 그대로 보인다
    expect(p?.diff).toContain("중요 메일: {{trigger.mail.from}}");
  });

  it("🔒 입력 키 순서가 바뀌어도(jsonb에서 다시 읽음) 승인 카드 해시가 같다", async () => {
    const s = setup();
    const reordered = JSON.parse(
      JSON.stringify(RULE, (_k, v: unknown) =>
        v !== null && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).toReversed())
          : v,
      ),
    ) as unknown;
    const t = s.tool("create_automation_rule");
    const a = await t.preview?.(ruleInputSchema.parse(RULE), { signal });
    const b = await t.preview?.(ruleInputSchema.parse(reordered), { signal });
    expect(previewHash(t.name, {}, b)).toBe(previewHash(t.name, {}, a));
  });
});
