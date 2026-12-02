import type { RJSFSchema } from "@rjsf/utils";
import { describe, expect, it } from "vitest";
import { collectIssues, CspSafeValidator } from "./csp-validator.ts";

const schema: RJSFSchema = {
  type: "object",
  required: ["name"],
  properties: {
    name: { type: "string", minLength: 2, maxLength: 5 },
    size: { type: "integer", minimum: 10, maximum: 32 },
    mode: { type: "string", enum: ["a", "b"] },
    tags: { type: "array", maxItems: 2, items: { type: "string", pattern: "^[a-z]+$" } },
  },
};

describe("CSP 안전 검증기", () => {
  it("올바른 값은 통과", () => {
    expect(collectIssues(schema, { name: "ab", size: 12, mode: "a", tags: ["x"] })).toEqual([]);
  });

  it("필수/길이/범위/enum/배열/패턴을 검사한다", () => {
    const issues = collectIssues(schema, { size: 5.5, mode: "c", tags: ["A", "b", "c"] });
    const paths = issues.map((i) => i.path.join("."));
    expect(paths).toEqual(expect.arrayContaining(["name", "size", "mode", "tags", "tags.0"]));
  });

  it("rjsf ValidationData 형식으로 돌려준다", () => {
    const v = new CspSafeValidator();
    const res = v.validateFormData({ name: "x" }, schema);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]?.property).toBe(".name");
    expect(res.errorSchema).toMatchObject({ name: { __errors: ["2자 이상이어야 합니다"] } });
    expect(v.isValid(schema, { name: "abc" }, schema)).toBe(true);
    expect(v.rawValidation(schema, { name: "x" }).validationError).toBeInstanceOf(Error);
  });
});
