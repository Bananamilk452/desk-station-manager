import { z } from "zod";
import { STDIO_ENV_NAME, type McpManager, type McpServerInput } from "./mcp.ts";
import type { AgentToolEntry } from "./tools.ts";

// 에이전트 도구 add_mcp_server 🔒
// 에이전트가 MCP 서버 등록을 제안하고, 사용자가 승인 카드에서 승인 + 본인 확인을 해야 등록된다 (external).
// 등록 뒤에도 도구 목록은 고정 전(pending)이라 사용자가 MCP 탭에서 도구를 승인하기 전에는 쓰이지 않는다.
// 비밀 값(헤더/환경변수 값)은 에이전트 입력으로 받지 않는다. 이름만 받고 값은 승인 카드나 MCP 탭에서 사용자가 넣는다.

const SECRET_NAME = /^[A-Za-z0-9_-]{1,64}$/;

export const addMcpInput = z
  .object({
    name: z.string().trim().min(1).max(80).describe("표시 이름 (예: GitHub)"),
    slug: z
      .string()
      .regex(/^[a-z0-9_]{1,24}$/)
      .describe("도구 이름 접두사. 소문자/숫자/밑줄 1~24자 (예: github)"),
    transport: z
      .enum(["http", "sse", "stdio"])
      .describe("원격 서버는 http(Streamable HTTP) 또는 sse, 로컬 명령은 stdio"),
    url: z.string().min(1).max(2048).optional().describe("http/sse 서버 주소 (https://...)"),
    command: z.string().trim().min(1).max(256).optional().describe("stdio 실행 명령 (예: npx)"),
    args: z.array(z.string().max(2000)).max(32).optional().describe("stdio 명령 인자"),
    secretNames: z
      .array(z.string().regex(SECRET_NAME))
      .max(8)
      .optional()
      .describe(
        "필요한 인증 헤더(http/sse) 또는 환경변수(stdio) 이름만. 값은 절대 넣지 않는다 (사용자가 직접 입력)",
      ),
  })
  .superRefine((v, ctx) => {
    if (v.transport === "stdio") {
      if (v.command === undefined)
        ctx.addIssue({ code: "custom", message: "stdio에는 command가 필요합니다" });
      for (const n of v.secretNames ?? [])
        if (!STDIO_ENV_NAME.test(n))
          ctx.addIssue({ code: "custom", message: `환경변수 이름 형식 오류: ${n}` });
    } else if (v.url === undefined) {
      ctx.addIssue({ code: "custom", message: "http/sse에는 url이 필요합니다" });
    }
  });

type AddMcpInput = z.infer<typeof addMcpInput>;

/** 승인 카드 입력(비밀 값)을 붙여 매니저 입력으로 바꾼다. 검증은 mcpServerInputSchema와 매니저가 다시 한다 */
export function toServerInput(i: AddMcpInput, secret: string | undefined): McpServerInput {
  const names = i.secretNames ?? [];
  const values = Object.fromEntries(
    names.map((n, idx) => [n, idx === 0 && secret !== undefined ? secret : ""]),
  );
  return i.transport === "stdio"
    ? {
        name: i.name,
        slug: i.slug,
        transport: "stdio",
        command: i.command ?? "",
        args: i.args ?? [],
        env: values,
      }
    : { name: i.name, slug: i.slug, transport: i.transport, url: i.url ?? "", headers: values };
}

export function mcpAdminTools(mcp: McpManager): AgentToolEntry[] {
  return [
    {
      name: "add_mcp_server",
      description:
        "새 MCP 서버를 등록한다. 사용자 승인과 본인 확인이 필요하다. 등록 뒤 사용자가 에이전트 앱 > MCP 탭에서 도구 목록을 승인해야 도구가 켜진다 (이번 대화에서는 바로 쓸 수 없다). 인증 값은 입력하지 말고 이름만 secretNames에 넣는다",
      risk: "external",
      baseRisk: "external",
      untrusted: false,
      inputSchema: addMcpInput,
      source: "core",
      moduleId: null,
      userFields: [
        { name: "secret", label: "인증 값 (선택, 첫 번째 헤더/환경변수에 저장)", secret: true },
      ],
      preview: (raw) => {
        const i = addMcpInput.parse(raw);
        const stdio = i.transport === "stdio";
        const names = i.secretNames ?? [];
        return Promise.resolve({
          title: "MCP 서버 추가",
          summary: stdio
            ? "terminal 컨테이너에서 아래 명령을 실행하는 MCP 서버를 등록합니다. 믿을 수 있는 명령인지 확인하세요."
            : "아래 주소의 원격 MCP 서버를 등록합니다. 등록 뒤 MCP 탭에서 도구 목록을 승인해야 쓰입니다.",
          fields: [
            { label: "이름", value: i.name },
            { label: "slug", value: i.slug },
            { label: "방식", value: i.transport },
            ...(stdio
              ? [
                  { label: "명령", value: i.command ?? "" },
                  { label: "인자", value: (i.args ?? []).join(" ") || "(없음)" },
                ]
              : [{ label: "주소", value: i.url ?? "" }]),
            {
              label: stdio ? "환경변수" : "헤더",
              value: names.length === 0 ? "(없음)" : names.join(", "),
            },
          ],
          links: [{ label: "MCP 설정", uri: "/app/agent?tab=mcp" }],
        });
      },
      execute: async (raw, ctx) => {
        const i = addMcpInput.parse(raw);
        const typed = ctx.userInput?.["secret"]?.trim();
        const secret = typed === undefined || typed === "" ? undefined : typed;
        const id = await mcp.create(toServerInput(i, secret));
        const info = await mcp.refresh(id);
        const missing = (i.secretNames ?? []).slice(secret === undefined ? 0 : 1);
        return {
          added: true,
          id,
          name: info.name,
          slug: info.slug,
          status: info.status,
          ...(info.lastError === null ? {} : { error: info.lastError }),
          pendingTools: (info.pending ?? []).map((t) => t.name),
          ...(missing.length === 0 ? {} : { secretsToFill: missing }),
          next: "사용자가 에이전트 앱 > MCP 탭에서 도구 목록을 확인하고 승인해야 도구가 켜집니다",
        };
      },
    },
  ];
}
