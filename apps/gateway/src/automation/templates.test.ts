import { describe, expect, it } from "vitest";
import {
  checkRef,
  conditionsMatch,
  malformed,
  nowScope,
  refs,
  render,
  stepWhen,
  TemplateError,
  type TemplateScope,
} from "./templates.ts";

const scope: TemplateScope = {
  trigger: { mail: { subject: "회의 안내", from: "a@b.com", snippet: null, n: 3 } },
  steps: { summary: { text: "요약입니다" }, extract: { events: [{ title: "주간 회의" }] } },
  now: { date: "2026-12-07" },
  rule: { name: "브리핑" },
};

describe("render (T12.7)", () => {
  it("문자열 안의 변수를 채우고, 변수 하나뿐이면 원래 값을 넘긴다", () => {
    expect(render("제목: {{trigger.mail.subject}} ({{now.date}})", scope)).toBe(
      "제목: 회의 안내 (2026-12-07)",
    );
    expect(render("{{trigger.mail.n}}", scope)).toBe(3);
    expect(render({ a: ["{{steps.summary.text}}", 1, true] }, scope)).toEqual({
      a: ["요약입니다", 1, true],
    });
    expect(render("{{ steps.extract.events.0.title }}", scope)).toBe("주간 회의");
  });

  it("🔒 없는 변수는 오류다 (빈 문자열로 넘어가지 않는다)", () => {
    expect(() => render("{{trigger.mail.body}}", scope)).toThrow(TemplateError);
    expect(() => render("{{steps.nope.text}}", scope)).toThrow(/값이 없습니다/);
    // 프로토타입 경로로 빠져나가지 못한다
    expect(() => render("{{trigger.mail.constructor}}", scope)).toThrow(TemplateError);
    expect(() => render("{{process.env}}", scope)).toThrow(TemplateError);
  });

  it("?? 는 앞에서부터 값이 있는 것을 쓰고, null은 빈 글자로 채운다", () => {
    expect(render("{{trigger.mail.snippet ?? trigger.mail.subject}}", scope)).toBe("회의 안내");
    expect(render("[{{trigger.mail.snippet}}]", scope)).toBe("[]");
  });

  it("wrap으로 값마다 감쌀 수 있다 (외부 콘텐츠)", () => {
    expect(
      render("요청: {{trigger.mail.subject}}", scope, { wrap: (p, t) => `<${p}>${t}</>` }),
    ).toBe("요청: <trigger.mail.subject>회의 안내</>");
  });
});

describe("refs/checkRef/malformed", () => {
  it("쓰는 변수와 저장 때 검사", () => {
    expect(refs({ x: "{{a.b ?? trigger.c}} {{steps.s.t}}" })).toEqual([
      "a.b",
      "trigger.c",
      "steps.s.t",
    ]);
    const ctx = { triggerVars: ["mail.subject", "webhook.body"], earlierSteps: ["summary"] };
    expect(checkRef("trigger.mail.subject", ctx)).toBeNull();
    expect(checkRef("trigger.webhook.body.items.0", ctx)).toBeNull();
    expect(checkRef("trigger.mail.body", ctx)).toMatch(/트리거에 없는/);
    expect(checkRef("steps.summary.text", ctx)).toBeNull();
    expect(checkRef("steps.later.text", ctx)).toMatch(/앞 단계/);
    expect(checkRef("now.date", ctx)).toBeNull();
    expect(checkRef("now.year", ctx)).not.toBeNull();
    expect(checkRef("env.HOME", ctx)).not.toBeNull();
    expect(malformed(["{{ok}}", "{{bad", "x }}"])).toHaveLength(2);
  });
});

describe("conditionsMatch", () => {
  it("모든 조건이 맞아야 한다. 대소문자 무시, 잘못된 정규식은 불일치", () => {
    expect(
      conditionsMatch(
        [
          { path: "trigger.mail.subject", op: "contains", value: "회의" },
          { path: "trigger.mail.from", op: "equals", value: "A@B.COM" },
        ],
        scope,
      ),
    ).toBe(true);
    expect(
      conditionsMatch([{ path: "trigger.mail.subject", op: "not_contains", value: "회의" }], scope),
    ).toBe(false);
    expect(
      conditionsMatch([{ path: "trigger.mail.snippet", op: "exists", value: "" }], scope),
    ).toBe(false);
    expect(
      conditionsMatch([{ path: "trigger.mail.subject", op: "matches", value: "(" }], scope),
    ).toBe(false);
    expect(
      conditionsMatch([{ path: "trigger.mail.subject", op: "matches", value: "^회의" }], scope),
    ).toBe(true);
  });
});

describe("stepWhen", () => {
  const s: TemplateScope = {
    ...scope,
    steps: { ...scope.steps, classify: { label: "중요", data: { confidence: 0.9 } } },
  };

  it("조건이 없으면 실행하고, 비교 방식이 없으면 값이 있을 때만 실행한다", () => {
    expect(stepWhen({}, s)).toEqual({ run: true });
    expect(stepWhen({ when: "steps.extract.events.0" }, s)).toEqual({ run: true });
    expect(stepWhen({ when: "trigger.mail.snippet" }, s)).toEqual({
      run: false,
      reason: "{{trigger.mail.snippet}} 값이 없어 건너뜀",
    });
  });

  it("분류 결과를 비교해 실행 여부를 정한다 (대소문자 무시)", () => {
    expect(
      stepWhen({ when: "steps.classify.label", whenOp: "equals", whenValue: "중요" }, s),
    ).toEqual({ run: true });
    const skip = stepWhen({ when: "steps.classify.label", whenOp: "equals", whenValue: "일반" }, s);
    expect(skip).toEqual({
      run: false,
      reason: '{{steps.classify.label}} 같음 "일반" 조건이 맞지 않아 건너뜀',
    });
    expect(
      stepWhen({ when: "steps.classify.label", whenOp: "not_equals", whenValue: "일반" }, s).run,
    ).toBe(true);
    expect(
      stepWhen({ when: "trigger.mail.from", whenOp: "equals", whenValue: "A@B.com" }, s).run,
    ).toBe(true);
    expect(stepWhen({ when: "steps.classify.missing", whenOp: "not_exists" }, s).run).toBe(true);
  });
});

describe("nowScope", () => {
  it("소유자 시간대 기준 날짜/시각", () => {
    const s = nowScope(new Date("2026-12-07T23:30:00Z"), "Asia/Seoul");
    expect(s["date"]).toBe("2026-12-08");
    expect(s["time"]).toBe("08:30");
    expect(s["tomorrow"]).toBe("2026-12-09");
  });
});
