import { describe, expect, it } from "vitest";
import { normalizePolicyPath, scopeBlocked, type AiPolicyItem } from "./policy.ts";

// 🔒 T10.18: AI 금지 폴더 판단 (상속, 정규화, 우회 경로)

const p = (
  kind: AiPolicyItem["kind"],
  target: string,
  accountId: string | null = null,
): AiPolicyItem => ({
  id: crypto.randomUUID(),
  kind,
  target,
  accountId,
  createdAt: new Date().toISOString(),
});

describe("normalizePolicyPath", () => {
  it("NFC, 중복/끝 슬래시, 백슬래시를 맞추고 `..`은 거부한다", () => {
    expect(normalizePolicyPath("/Docs//비밀/")).toBe("/Docs/비밀");
    expect(normalizePolicyPath("/Docs\\비밀")).toBe("/Docs/비밀");
    // NFD(자모 분리) → NFC
    expect(normalizePolicyPath("/\u1100\u1161")).toBe("/가");
    expect(normalizePolicyPath("/Docs/../비밀")).toBeNull();
    expect(normalizePolicyPath("Docs")).toBeNull();
    expect(normalizePolicyPath("/a\0b")).toBeNull();
    expect(normalizePolicyPath("/")).toBe("/");
  });
});

describe("scopeBlocked: 파일/메모 경로", () => {
  const policies = [p("path", "/Docs/비밀")];

  it("폴더 자신과 하위는 금지, 이름이 비슷한 형제는 허용", () => {
    expect(scopeBlocked({ type: "path", path: "/Docs/비밀" }, policies)).toBe(true);
    expect(scopeBlocked({ type: "path", path: "/Docs/비밀/2026/계약.md" }, policies)).toBe(true);
    expect(scopeBlocked({ type: "path", path: "/Docs/비밀문서.md" }, policies)).toBe(false);
    expect(scopeBlocked({ type: "path", path: "/Docs/공개.md" }, policies)).toBe(false);
  });

  it("우회 표기(중복 슬래시, NFD, 끝 슬래시)도 같은 경로로 본다", () => {
    expect(scopeBlocked({ type: "path", path: "/Docs//비밀/a.md" }, policies)).toBe(true);
    expect(scopeBlocked({ type: "path", path: "/Docs/비밀/".normalize("NFD") }, policies)).toBe(
      true,
    );
  });

  it("정규화할 수 없는 경로는 금지로 본다", () => {
    expect(scopeBlocked({ type: "path", path: "/Docs/x/../비밀/a.md" }, [])).toBe(true);
  });

  it("루트 금지는 전부 금지", () => {
    expect(scopeBlocked({ type: "path", path: "/아무거나.txt" }, [p("path", "/")])).toBe(true);
  });
});

describe("scopeBlocked: 메일 폴더", () => {
  const acc = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  const policies = [p("mail_folder", "INBOX/급여", acc)];

  it("같은 계정의 폴더와 하위 폴더만 금지 (구분자 기준)", () => {
    const scope = (folderPath: string, accountId = acc, delimiter: string | null = "/") => ({
      type: "mail" as const,
      accountId,
      folderPath,
      delimiter,
    });
    expect(scopeBlocked(scope("INBOX/급여"), policies)).toBe(true);
    expect(scopeBlocked(scope("INBOX/급여/2026"), policies)).toBe(true);
    expect(scopeBlocked(scope("INBOX/급여명세"), policies)).toBe(false);
    expect(scopeBlocked(scope("INBOX"), policies)).toBe(false);
    expect(scopeBlocked(scope("INBOX/급여", other), policies)).toBe(false);
    // 구분자를 모르면 `/`, `.` 모두 하위로 본다
    expect(scopeBlocked(scope("INBOX/급여.2026", acc, null), policies)).toBe(true);
  });

  it("경로 금지는 메일에 적용되지 않는다 (종류가 다르다)", () => {
    expect(
      scopeBlocked({ type: "mail", accountId: acc, folderPath: "INBOX", delimiter: "/" }, [
        p("path", "/"),
      ]),
    ).toBe(false);
  });
});
