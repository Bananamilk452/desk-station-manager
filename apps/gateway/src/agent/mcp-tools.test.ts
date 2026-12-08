import type { McpServerInfo } from "@desk/shared";
import { describe, expect, it } from "vitest";
import { mcpServerInputSchema, type McpManager, type McpServerInput } from "./mcp.ts";
import { addMcpInput, mcpAdminTools, toServerInput } from "./mcp-tools.ts";

// 🔒 add_mcp_server: 승인 + 본인 확인(external), 비밀 값은 에이전트 입력이 아니라 승인 카드에서만 받는다

const signal = new AbortController().signal;
const unused = () => Promise.reject(new Error("unused"));
const ok = (v: Record<string, unknown>) =>
  addMcpInput.safeParse({ name: "x", slug: "x", ...v }).success;

function fakeManager(created: McpServerInput[]): McpManager {
  const info: McpServerInfo = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "GitHub",
    slug: "github",
    transport: "http",
    url: "https://mcp.example.com/mcp",
    command: null,
    args: [],
    enabled: true,
    status: "pending",
    lastError: null,
    secretNames: ["Authorization"],
    tools: [],
    pending: [{ name: "list_issues", description: "", inputSchema: {} }],
  };
  return {
    list: unused,
    create: (input) => {
      created.push(input);
      return Promise.resolve(info.id);
    },
    update: unused,
    remove: unused,
    setEnabled: unused,
    refresh: () => Promise.resolve(info),
    approveTools: unused,
    setToolPolicy: unused,
    tools: unused,
    health: unused,
    closeAll: unused,
    stdioSpec: unused,
  };
}

describe("add_mcp_server", () => {
  const [tool] = mcpAdminTools(fakeManager([]));

  it("external 위험도라 항상 승인과 본인 확인을 거친다", () => {
    expect(tool?.risk).toBe("external");
    expect(tool?.baseRisk).toBe("external");
  });

  it("에이전트 입력에 비밀 값을 넣을 자리가 없다", () => {
    const parsed = addMcpInput.parse({
      name: "GitHub",
      slug: "github",
      transport: "http",
      url: "https://mcp.example.com/mcp",
      secretNames: ["Authorization"],
      headers: { Authorization: "Bearer leaked" },
    });
    expect(JSON.stringify(parsed)).not.toContain("leaked");
    expect(ok({ transport: "http", url: "https://a.example", secretNames: ["A: b"] })).toBe(false);
  });

  it("방식별 필수 값과 stdio 환경변수 이름을 검사한다", () => {
    expect(ok({ transport: "http" })).toBe(false);
    expect(ok({ transport: "stdio" })).toBe(false);
    expect(ok({ transport: "stdio", command: "npx", secretNames: ["BAD-NAME"] })).toBe(false);
    expect(ok({ slug: "Bad", transport: "sse", url: "u" })).toBe(false);
    expect(ok({ transport: "stdio", command: "npx", secretNames: ["API_KEY"] })).toBe(true);
  });

  it("승인 카드에서 받은 값만 첫 번째 이름에 넣고 나머지는 비워 둔다", () => {
    const i = addMcpInput.parse({
      name: "S",
      slug: "s",
      transport: "stdio",
      command: "npx",
      args: ["-y", "pkg"],
      secretNames: ["API_KEY", "OTHER"],
    });
    const out = toServerInput(i, "k");
    expect(out).toEqual({
      name: "S",
      slug: "s",
      transport: "stdio",
      command: "npx",
      args: ["-y", "pkg"],
      env: { API_KEY: "k", OTHER: "" },
    });
    // 매니저 스키마로도 통과해야 한다 (차단 환경변수 등은 여기서 거른다)
    expect(mcpServerInputSchema.safeParse(out).success).toBe(true);
    expect(
      mcpServerInputSchema.safeParse(
        toServerInput({ ...i, secretNames: ["LD_PRELOAD"] }, "/tmp/x.so"),
      ).success,
    ).toBe(false);
  });

  it("미리보기에 주소/명령과 헤더 이름을 보여 준다 (값은 없다)", async () => {
    const p = await tool?.preview?.(
      {
        name: "GitHub",
        slug: "github",
        transport: "http",
        url: "https://mcp.example.com/mcp",
        secretNames: ["Authorization"],
      },
      { signal },
    );
    const fields = Object.fromEntries((p?.fields ?? []).map((f) => [f.label, f.value]));
    expect(fields["주소"]).toBe("https://mcp.example.com/mcp");
    expect(fields["헤더"]).toBe("Authorization");
  });

  it("등록하고 도구는 승인 대기로 남긴다. 승인 카드 값이 없으면 채울 이름을 알려 준다", async () => {
    const created: McpServerInput[] = [];
    const [t] = mcpAdminTools(fakeManager(created));
    const input = {
      name: "GitHub",
      slug: "github",
      transport: "http",
      url: "https://mcp.example.com/mcp",
      secretNames: ["Authorization"],
    };
    const out = (await t?.execute(input, { signal })) as Record<string, unknown>;
    expect(created[0]).toMatchObject({ headers: { Authorization: "" } });
    expect(out["pendingTools"]).toEqual(["list_issues"]);
    expect(out["secretsToFill"]).toEqual(["Authorization"]);

    const out2 = (await t?.execute(input, {
      signal,
      userInput: { secret: " Bearer t " },
    })) as Record<string, unknown>;
    expect(created[1]).toMatchObject({ headers: { Authorization: "Bearer t" } });
    expect(out2["secretsToFill"]).toBeUndefined();
    expect(JSON.stringify(out2)).not.toContain("Bearer t");
  });
});
