import {
  ErrorSchemaBuilder,
  type CustomValidator,
  type ErrorSchema,
  type ErrorTransformer,
  type FormContextType,
  type RJSFSchema,
  type RJSFValidationError,
  type UiSchema,
  type ValidationData,
  type ValidatorType,
} from "@rjsf/utils";

// rjsf용 CSP 안전 검증기 (ADR 010).
// @rjsf/validator-ajv8은 스키마를 new Function으로 컴파일해서 CSP에 'unsafe-eval'이 필요하다.
// 설정 폼은 서버가 zod로 최종 검증하므로, 클라이언트는 자주 쓰는 JSON Schema 키워드만 즉시 피드백용으로 검사한다.

type Schema = RJSFSchema;
type Data = Record<string, unknown>;

interface Issue {
  path: string[];
  message: string;
}

function typeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
}

function matchesType(expected: string, v: unknown): boolean {
  const t = typeOf(v);
  if (expected === "number") return t === "number" || t === "integer";
  return t === expected;
}

function isRecord(v: unknown): v is Data {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asSchema(v: unknown): Schema | null {
  return isRecord(v) ? v : null;
}

export function collectIssues(schema: Schema, value: unknown, path: string[] = []): Issue[] {
  const out: Issue[] = [];
  if (value === undefined) return out;
  const types =
    schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.length > 0 && !types.some((t) => matchesType(t, value))) {
    out.push({ path, message: `${types.join(" 또는 ")} 형식이어야 합니다` });
    return out;
  }
  if (schema.enum !== undefined && !schema.enum.some((e) => e === value)) {
    out.push({ path, message: "허용된 값 중 하나여야 합니다" });
  }
  if (schema.const !== undefined && schema.const !== value)
    out.push({ path, message: "값이 올바르지 않습니다" });
  if (typeof value === "string") {
    const len = [...new Intl.Segmenter("und", { granularity: "grapheme" }).segment(value)].length;
    if (schema.minLength !== undefined && len < schema.minLength)
      out.push({ path, message: `${schema.minLength}자 이상이어야 합니다` });
    if (schema.maxLength !== undefined && len > schema.maxLength)
      out.push({ path, message: `${schema.maxLength}자 이하여야 합니다` });
    if (schema.pattern !== undefined) {
      try {
        if (!new RegExp(schema.pattern, "u").test(value))
          out.push({ path, message: "형식이 올바르지 않습니다" });
      } catch {
        // 브라우저가 해석하지 못하는 패턴은 서버 검증에 맡긴다
      }
    }
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum)
      out.push({ path, message: `${schema.minimum} 이상이어야 합니다` });
    if (schema.maximum !== undefined && value > schema.maximum)
      out.push({ path, message: `${schema.maximum} 이하여야 합니다` });
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum)
      out.push({ path, message: `${schema.exclusiveMinimum}보다 커야 합니다` });
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum)
      out.push({ path, message: `${schema.exclusiveMaximum}보다 작아야 합니다` });
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems)
      out.push({ path, message: `항목이 ${schema.minItems}개 이상이어야 합니다` });
    if (schema.maxItems !== undefined && value.length > schema.maxItems)
      out.push({ path, message: `항목이 ${schema.maxItems}개 이하여야 합니다` });
    const items = asSchema(schema.items);
    if (items !== null)
      value.forEach((v, i) => out.push(...collectIssues(items, v, [...path, String(i)])));
  }
  if (isRecord(value)) {
    const obj = value;
    for (const key of schema.required ?? []) {
      if (obj[key] === undefined || obj[key] === "")
        out.push({ path: [...path, key], message: "필수 항목입니다" });
    }
    for (const [key, sub] of Object.entries(schema.properties ?? {})) {
      const s = asSchema(sub);
      if (s !== null) out.push(...collectIssues(s, obj[key], [...path, key]));
    }
  }
  return out;
}

export class CspSafeValidator implements ValidatorType<Data, Schema, FormContextType> {
  validateFormData(
    formData: Data | undefined,
    schema: Schema,
    // 사용자 정의 검증(customValidate)은 쓰지 않는다
    _customValidate?: CustomValidator<Data, Schema, FormContextType>,
    transformErrors?: ErrorTransformer<Data, Schema, FormContextType>,
    uiSchema?: UiSchema<Data, Schema, FormContextType>,
  ): ValidationData<Data> {
    const issues = collectIssues(schema, formData ?? {});
    let errors: RJSFValidationError[] = issues.map((i) => ({
      name: "custom",
      property: i.path.length === 0 ? "." : `.${i.path.join(".")}`,
      message: i.message,
      stack: `${i.path.join(".") || "(root)"}: ${i.message}`,
    }));
    if (transformErrors !== undefined) errors = transformErrors(errors, uiSchema);
    const builder = new ErrorSchemaBuilder<Data>();
    for (const e of errors)
      builder.addErrors(e.message ?? "", (e.property ?? ".").split(".").filter(Boolean));
    const errorSchema: ErrorSchema<Data> = builder.ErrorSchema;
    return { errors, errorSchema };
  }

  isValid(schema: Schema, formData: Data | undefined, _rootSchema: Schema): boolean {
    return collectIssues(schema, formData).length === 0;
  }

  rawValidation(schema: Schema, formData?: Data): { validationError?: Error } {
    const issues = collectIssues(schema, formData);
    return issues.length === 0
      ? {}
      : { validationError: new Error(issues.map((i) => i.message).join("; ")) };
  }
}
