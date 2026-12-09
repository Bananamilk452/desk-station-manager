import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { hindsightReply } from "./hindsight.ts";

// E2E용 가짜 LLM (OpenAI 호환 `/v1/chat/completions`, `/v1/models`)과 가짜 원격 MCP 서버(`/mcp`, Streamable HTTP JSON 응답).
// 실제 LLM에 대고 테스트하지 않는다 (SPEC 10절 8항). 마지막 사용자 발화의 키워드로 정해진 도구 호출을 돌려준다.
// Hindsight의 메모리 추출/정리 요청(response_format이 json)은 hindsight.ts가 답한다.

const PORT = Number(process.env["PORT"] ?? 9100);
type Json = Record<string, unknown>;

interface ChatMessage {
  role: string;
  content?: unknown;
  tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

const textOf = (c: unknown): string =>
  typeof c === "string"
    ? c
    : Array.isArray(c)
      ? c
          .map((p) =>
            typeof p === "object" && p !== null && "text" in p ? String((p as Json)["text"]) : "",
          )
          .join("")
      : "";

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** AI 액션 응답 (e2e/phase10). 입력 본문은 <untrusted_content> 안에 있다 */
function aiActionReply(action: string, prompt: string): string {
  const body = (
    /<untrusted_content[^>]*>\n([\s\S]*?)\n<\/untrusted_content>/.exec(prompt)?.[1] ?? ""
  ).replace(/^\[(메일|메모) 제목\][^\n]*\n\n?/, "");
  const today =
    /오늘: (\d{4}-\d{2}-\d{2})/.exec(prompt)?.[1] ?? new Date().toISOString().slice(0, 10);
  switch (action) {
    case "summarize":
      return "- 거래처가 2027년 상반기 견적서를 요청했다\n- 회신 마감은 금요일\n- 다음 주 화요일 오후 2시에 미팅 제안";
    case "translate":
      return body.includes("견적")
        ? "Hello, please send us the quote for the first half of 2027 by Friday."
        : "Translated text";
    case "reply_draft":
      return "안녕하세요.\n\n견적 요청 잘 받았습니다. 금요일까지 견적서를 보내 드리겠습니다.\n\n감사합니다.";
    case "classify": {
      const labels = JSON.parse(/라벨 목록: (\[.*\])/.exec(prompt)?.[1] ?? "[]") as string[];
      // "중요/일반" 분류 (ADR 057): 광고/뉴스레터는 일반
      if (labels.includes("일반") && /특가|광고|뉴스레터|newsletter|할인/i.test(prompt))
        return JSON.stringify({ label: "일반", confidence: 0.88, reason: "광고성 메일이다" });
      const label = labels.find((l) => l.includes("업무")) ?? labels[0] ?? "업무";
      return JSON.stringify({ label, confidence: 0.92, reason: "거래처 견적 요청이다" });
    }
    case "extract":
      return `\`\`\`json\n${JSON.stringify({
        items: [
          { type: "task", title: "견적서 회신", due: addDays(today, 3) },
          { type: "event", title: "견적 미팅", start: `${addDays(today, 8)}T14:00` },
        ],
      })}\n\`\`\``;
    case "proofread":
      return body.replace(/됬/g, "됐").replace(/할께/g, "할게").replace(/몇일/g, "며칠");
    default:
      return "알 수 없는 AI 액션";
  }
}

const IMPORTANT_MAIL_RULE = {
  name: "중요한 메일만 알림",
  description: "새 메일 → AI 분류 → 중요하면 알림",
  trigger: { type: "mail.new", config: {} },
  steps: [
    {
      id: "classify",
      name: "중요도 분류",
      action: "automation.ai",
      input: {
        action: "classify",
        target: { kind: "mail", id: "{{trigger.mail.id}}" },
        options: {
          labels: ["중요", "일반"],
          criteria:
            "사람이 직접 보냈고 답장이나 조치가 필요하면 중요. 광고, 뉴스레터, 자동 알림은 일반.",
        },
      },
    },
    {
      id: "notify",
      name: "알림",
      action: "automation.notify",
      when: "steps.classify.label",
      whenOp: "equals",
      whenValue: "중요",
      input: {
        title: "중요 메일: {{trigger.mail.from}}",
        body: "{{trigger.mail.subject}}\n{{steps.classify.data.reason ?? trigger.mail.snippet}}",
        link: "{{trigger.mail.link}}",
      },
    },
  ],
  limits: { maxRunsPerHour: 60 },
};

/** 시나리오: 마지막 user 발화 → 첫 도구 호출. 도구 결과를 받으면 다음 단계 또는 마지막 답변 */
function plan(
  messages: ChatMessage[],
  toolNames: string[],
): { tool?: { name: string; args: Json }; text?: string } {
  const lastUserIdx = messages.map((m) => m.role).lastIndexOf("user");
  // `/skill` 지정으로 앞에 붙은 스킬 본문과 턴 맥락(시각/메모리)은 빼고 실제 요청만 본다
  const user = textOf(messages[lastUserIdx]?.content)
    .replace(/<skill name="[^"]*">[\s\S]*?<\/skill>/g, "")
    .replace(/<turn_context>[\s\S]*?<\/turn_context>/g, "");
  const after = messages.slice(lastUserIdx + 1);
  const toolResults = after.filter((m) => m.role === "tool").map((m) => textOf(m.content));
  const called = after.flatMap((m) => (m.tool_calls ?? []).map((t) => t.function.name));
  const has = (n: string) => toolNames.includes(n);

  // 10단계: AI 액션 (도구 없음, 결과만). 프롬프트 첫 줄의 `[AI 액션: <id>]`로 고른다
  const aiAction = /^\[AI 액션: ([a-z_]+)/.exec(user)?.[1];
  if (aiAction !== undefined) return { text: aiActionReply(aiAction, user) };

  if (/기억해/.test(user) && has("remember")) {
    if (!called.includes("remember"))
      return {
        tool: {
          name: "remember",
          args: { content: "사용자는 회의록을 PDF로 받는 것을 좋아한다." },
        },
      };
    return { text: "기억했습니다." };
  }
  if (/회의록/.test(user) && has("search")) {
    if (!called.includes("search"))
      return { tool: { name: "search", args: { query: "회의록", limit: 5 } } };
    const link = /\/app\/notes\?path=[^"\\\s)]+/.exec(toolResults.join("\n"))?.[0];
    return {
      text: `회의록을 찾았습니다. 12월 회의에서는 검색 기능 일정과 스포트라이트 배포 계획을 논의했습니다.${
        link === undefined ? "" : `\n\n출처: [주간 회의록 12월](${link})`
      }`,
    };
  }
  if (/메모 만들어/.test(user) && has("create_note")) {
    if (!called.includes("create_note"))
      return {
        tool: {
          name: "create_note",
          args: {
            path: "에이전트/할 일.md",
            content: "# 할 일\n\n- 검색 품질 확인\n- 배포 일정 공유\n",
          },
        },
      };
    return {
      text: "메모를 만들었습니다: [할 일](/app/notes?path=%2FNotes%2F%EC%97%90%EC%9D%B4%EC%A0%84%ED%8A%B8%2F%ED%95%A0%20%EC%9D%BC.md)",
    };
  }
  // 8단계: 폰 문자 보내기 (external → 승인 + 본인 확인, ADR 041)
  if (/문자/.test(user) && has("send_sms")) {
    if (!called.includes("send_sms"))
      return {
        tool: { name: "send_sms", args: { to: ["010-1234-5678"], text: "회의가 10분 늦어집니다" } },
      };
    return { text: `문자 전송 결과: ${toolResults.join(" ").slice(0, 300)}` };
  }
  if (/메일 초안/.test(user) && has("draft_mail")) {
    if (!called.includes("draft_mail"))
      return {
        tool: {
          name: "draft_mail",
          args: {
            to: ["팀장 <boss@example.com>"],
            subject: "[공유] 12월 회의 요약",
            body: "팀장님 안녕하세요.\n\n12월 회의 내용을 요약해 공유드립니다.\n\n감사합니다.",
          },
        },
      };
    return { text: "메일 초안을 만들었습니다. 보내려면 '보내 줘'라고 말씀해 주세요." };
  }
  if (/보내 줘/.test(user) && has("send_mail")) {
    const all = messages.map((m) => textOf(m.content)).join("\n");
    const draftId = [...all.matchAll(/"draftId":\s*"([0-9a-f-]{36})"/g)].at(-1)?.[1];
    if (!called.includes("send_mail") && draftId !== undefined)
      return { tool: { name: "send_mail", args: { draftId } } };
    return {
      text: toolResults.some((r) => r.includes('"sent": true') || r.includes('"sent":true'))
        ? "메일을 보냈습니다."
        : "보내지 않았습니다.",
    };
  }
  // 7단계: 에이전트 터미널 도구, 스킬 스크립트, stdio MCP (terminal 컨테이너)
  if (/스킬 스크립트/.test(user) && has("run_skill_script")) {
    if (!called.includes("run_skill_script"))
      return {
        tool: {
          name: "run_skill_script",
          args: { skill: "hello-script", script: "scripts/hello.py", args: ["데스크"] },
        },
      };
    return { text: `스크립트 결과: ${toolResults.join(" ").slice(0, 300)}` };
  }
  if (/터미널/.test(user) && has("terminal_run")) {
    if (!called.includes("terminal_run"))
      return {
        tool: {
          name: "terminal_run",
          args: { command: 'uname -s && whoami && echo "home=$HOME"' },
        },
      };
    return { text: `터미널 결과: ${toolResults.join(" ").slice(0, 300)}` };
  }
  // 8단계: 폰으로 파일 보내기 (external → 승인 + 본인 확인)
  if (/폰으로/.test(user) && has("send_phone_file")) {
    if (!called.includes("send_phone_file"))
      return { tool: { name: "send_phone_file", args: { path: "/phase8/에이전트 메모.txt" } } };
    return { text: `폰 전송 결과: ${toolResults.join(" ").slice(0, 300)}` };
  }
  if (/stdio/.test(user)) {
    const t = toolNames.find((n) => n.startsWith("mcp__local__greet"));
    if (t !== undefined && !called.includes(t))
      return { tool: { name: t, args: { name: "데스크" } } };
    return {
      text:
        toolResults.length > 0
          ? `stdio 결과: ${toolResults.join(" ").slice(0, 300)}`
          : "stdio MCP 도구가 없습니다.",
    };
  }
  if (/MCP/.test(user)) {
    const mcpTool = toolNames.find((n) => n.startsWith("mcp__mock__echo"));
    if (mcpTool !== undefined && !called.includes(mcpTool))
      return { tool: { name: mcpTool, args: { text: "안녕 MCP" } } };
    return {
      text:
        toolResults.length > 0
          ? `MCP 결과: ${toolResults.join(" ").slice(0, 200)}`
          : "MCP 도구가 없습니다.",
    };
  }
  if (/기억해/.test(user) && has("remember")) {
    if (!called.includes("remember"))
      return {
        tool: {
          name: "remember",
          args: { content: "사용자는 회의록을 PDF로 받는 것을 좋아한다." },
        },
      };
    return { text: "기억했습니다." };
  }
  if (/PDF로/.test(user) && has("create_document")) {
    if (!called.includes("create_document"))
      return {
        tool: {
          name: "create_document",
          args: {
            path: "/Docs/회의 요약.pdf",
            format: "pdf",
            title: "회의 요약",
            markdown:
              "# 회의 요약\n\n- 검색 기능 일정\n- 스포트라이트 배포 계획\n\n| 항목 | 담당 |\n| --- | --- |\n| 검색 | 김민준 |\n",
          },
        },
      };
    return { text: "PDF 문서를 만들었습니다: /Docs/회의 요약.pdf" };
  }
  if (/PDF 읽어/.test(user) && has("pdf_read")) {
    if (!called.includes("pdf_read"))
      return { tool: { name: "pdf_read", args: { input: "/Docs/회의 요약.pdf" } } };
    return { text: `PDF 내용: ${toolResults.join(" ").slice(0, 300)}` };
  }
  // 12단계 이후: 메일 알림을 끄고 "중요한 메일만 알림" 규칙을 만든다 (ADR 057, 쓰기 도구는 승인)
  if (/중요한 메일/.test(user) && has("create_automation_rule")) {
    if (!called.includes("set_notification_pref"))
      return {
        tool: {
          name: "set_notification_pref",
          args: { category: "mail.new", enabled: false },
        },
      };
    if (!called.includes("create_automation_rule"))
      return { tool: { name: "create_automation_rule", args: IMPORTANT_MAIL_RULE } };
    const link = /\/app\/automation\?rule=[0-9a-f-]{36}/.exec(toolResults.join("\n"))?.[0];
    return {
      text: `새 메일 알림을 끄고 '중요한 메일만 알림' 규칙을 만들었습니다. 새 메일이 오면 AI가 중요/일반으로 나눠 중요한 메일만 알려 드립니다.${
        link === undefined ? "" : `\n\n[규칙 보기](${link})`
      }`,
    };
  }
  if (/메일 확인/.test(user) && has("read_mail")) {
    if (!called.includes("read_mail"))
      return { tool: { name: "read_mail", args: { query: "", limit: 5 } } };
    return { text: "받은편지함을 확인했습니다." };
  }
  return { text: `안녕하세요! 무엇을 도와드릴까요? (${user.slice(0, 40)})` };
}

function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

const usage = { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 };

function chat(req: IncomingMessage, res: ServerResponse, body: Json) {
  const messages = (body["messages"] as ChatMessage[] | undefined) ?? [];
  const model = typeof body["model"] === "string" ? body["model"] : "mock";
  const rf = body["response_format"] as Json | undefined;
  // Hindsight (메모리 추출/정리/reflect): json 응답, 스트리밍 아님
  if (rf !== undefined && (rf["type"] === "json_object" || rf["type"] === "json_schema")) {
    const content = hindsightReply(body) ?? "{}";
    return send(res, 200, {
      id: `chatcmpl-${randomUUID()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage,
    });
  }
  const tools = ((body["tools"] as Array<{ function: { name: string } }> | undefined) ?? []).map(
    (t) => t.function.name,
  );
  const p = plan(messages, tools);
  if (body["stream"] !== true) {
    const message = p.tool
      ? {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: `call_${randomUUID().slice(0, 8)}`,
              type: "function",
              function: { name: p.tool.name, arguments: JSON.stringify(p.tool.args) },
            },
          ],
        }
      : { role: "assistant", content: p.text ?? "" };
    return send(res, 200, {
      id: `chatcmpl-${randomUUID()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, message, finish_reason: p.tool ? "tool_calls" : "stop" }],
      usage,
    });
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const id = `chatcmpl-${randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const chunk = (delta: Json, finish: string | null) =>
    res.write(
      `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
    );
  chunk({ role: "assistant", content: "" }, null);
  if (p.tool) {
    chunk(
      {
        tool_calls: [
          {
            index: 0,
            id: `call_${randomUUID().slice(0, 8)}`,
            type: "function",
            function: { name: p.tool.name, arguments: JSON.stringify(p.tool.args) },
          },
        ],
      },
      null,
    );
    chunk({}, "tool_calls");
  } else {
    // 글자 단위로 나눠 스트리밍 표시를 확인할 수 있게 한다
    const text = p.text ?? "";
    for (let i = 0; i < text.length; i += 12) chunk({ content: text.slice(i, i + 12) }, null);
    chunk({}, "stop");
  }
  res.write(
    `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [], usage })}\n\n`,
  );
  res.write("data: [DONE]\n\n");
  res.end();
}

// ── 가짜 MCP 서버 (Streamable HTTP, JSON 응답) ──
let mcpTools = [
  {
    name: "echo",
    description: "받은 글을 그대로 돌려준다",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
];

function mcp(req: IncomingMessage, res: ServerResponse, raw: string) {
  if (req.method !== "POST") return send(res, 405, { error: "method not allowed" });
  if (req.headers["authorization"] !== "Bearer mock-mcp-token")
    return send(res, 401, {
      jsonrpc: "2.0",
      error: { code: -32001, message: "unauthorized" },
      id: null,
    });
  const msg = JSON.parse(raw) as Json;
  const id = msg["id"];
  const method = typeof msg["method"] === "string" ? msg["method"] : "";
  if (id === undefined || id === null) {
    res.writeHead(202).end();
    return;
  }
  const reply = (result: unknown) =>
    send(res, 200, { jsonrpc: "2.0", id, result }, { "mcp-session-id": "mock-session" });
  switch (method) {
    case "initialize":
      return reply({
        protocolVersion: (msg["params"] as Json | undefined)?.["protocolVersion"] ?? "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "mock-mcp", version: "1.0.0" },
      });
    case "tools/list":
      return reply({ tools: mcpTools });
    case "tools/call": {
      const params = msg["params"] as Json;
      const args = (params["arguments"] as Json | undefined) ?? {};
      return reply({
        content: [
          { type: "text", text: `echo: ${typeof args["text"] === "string" ? args["text"] : ""}` },
        ],
        isError: false,
      });
    }
    case "ping":
      return reply({});
    default:
      return send(res, 200, {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: "Method not found" },
      });
  }
}

createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const raw = req.method === "POST" ? await readBody(req) : "";
    if (url.pathname === "/health") return send(res, 200, { ok: true });
    if (url.pathname === "/v1/models")
      return send(res, 200, { object: "list", data: [{ id: "mock-agent" }, { id: "mock-fast" }] });
    if (url.pathname === "/v1/chat/completions" && req.method === "POST")
      return chat(req, res, JSON.parse(raw) as Json);
    if (url.pathname === "/mcp") return mcp(req, res, raw);
    // 테스트가 MCP 도구 목록을 바꿔 "rug pull"을 흉내 낸다
    if (url.pathname === "/control/mcp-tools" && req.method === "POST") {
      mcpTools = JSON.parse(raw) as typeof mcpTools;
      return send(res, 200, { ok: true });
    }
    send(res, 404, { error: "not found" });
  })().catch((err: unknown) => send(res, 500, { error: String(err) }));
}).listen(PORT, () => console.log(`mock-llm listening on ${PORT}`));
