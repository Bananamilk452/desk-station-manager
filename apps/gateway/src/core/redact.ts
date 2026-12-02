// 로그/에러/응답에서 시크릿을 지우는 유틸 (T1.5, SPEC 6.4 마지막 항목).
// 1) 키 이름이 민감해 보이면 값을 통째로 가린다.
// 2) 등록된 시크릿 원문(마스터 키, 세션 키 등)이 문자열 안에 섞여 있으면 그 부분을 가린다.

export const REDACTED = "[REDACTED]";

const SENSITIVE_KEY =
  /(pass(word|wd|phrase)?|secret|token|api[-_]?key|authorization|cookie|private[-_]?key|master[-_]?key|session[-_]?key|credential|recovery[-_]?code|p256dh|^auth$|^code$|^codes$|^cipher(text)?$)/i;

const knownSecrets = new Set<string>();

/** 원문이 로그에 나오면 안 되는 값을 등록한다. 짧은 값(8자 미만)은 오탐이 많아 등록하지 않는다. */
export function registerSecretValue(value: string): void {
  if (value.length >= 8) knownSecrets.add(value);
}

/** 테스트용 */
export function clearRegisteredSecrets(): void {
  knownSecrets.clear();
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

export function scrubString(value: string): string {
  let out = value;
  for (const secret of knownSecrets) {
    if (out.includes(secret)) out = out.split(secret).join(REDACTED);
  }
  return out;
}

/** 객체를 복사하면서 민감한 키의 값을 가린다. 순환 참조와 깊이를 제한한다. */
export function redactDeep(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (typeof value === "string") return scrubString(value);
  if (value === null || typeof value !== "object") return value;
  if (depth > 8) return "[Depth]";
  if (seen.has(value)) return "[Circular]";
  seen.add(value);

  if (value instanceof Error) {
    const out: Record<string, unknown> = {
      type: value.name,
      message: scrubString(value.message),
    };
    if (value.stack !== undefined) out["stack"] = scrubString(value.stack);
    for (const [k, v] of Object.entries(value)) {
      out[k] = isSensitiveKey(k) ? REDACTED : redactDeep(v, depth + 1, seen);
    }
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1, seen));
  if (value instanceof Date) return value;

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] =
      isSensitiveKey(k) && v !== undefined && v !== null
        ? REDACTED
        : redactDeep(v, depth + 1, seen);
  }
  return out;
}
