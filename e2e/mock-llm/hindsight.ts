// Hindsight가 메모리 추출/정리/reflect 때 보내는 json 요청에 답한다 (가짜 LLM). 모르는 요청이면 null.
// Hindsight v1.3.1 기준 (ADR 036). 요청 종류는 프롬프트의 고정 문구로 가린다:
// - retain(사실 추출): user에 "Extract facts from the following chunk", 응답은 FactExtractionResponse
// - consolidation: system이 "You keep a long-term memory", 응답은 {"facts":[...], "deletes":[]}
// - consolidation 중복 판정: "You reconcile long-term memory observations", 응답은 keep
// - reflect 도구 턴(json_schema strict): 마지막 user가 "Call `이름` now" (지정 호출, 인자만) 또는
//   "Decide your next step" (자유 호출, {"call":{name, arguments}})

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

const textOf = (c: unknown): string =>
  typeof c === "string"
    ? c
    : Array.isArray(c)
      ? c.map((p) => (isObj(p) && typeof p["text"] === "string" ? p["text"] : "")).join("")
      : "";

interface Msg {
  role: string;
  text: string;
}

function messagesOf(body: Json): Msg[] {
  const raw = body["messages"];
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(isObj)
    .map((m) => ({
      role: typeof m["role"] === "string" ? m["role"] : "",
      text: textOf(m["content"]),
    }));
}

// ── retain: 사실 추출 ──

const SPEAKER = /^(사용자|비서|어시스턴트|user|assistant)\s*[:：]\s*(.+)$/i;

function chunkContent(user: string): string {
  const start = user.indexOf("\nContent:\n");
  if (start < 0) return "";
  const rest = user.slice(start + "\nContent:\n".length);
  const end = rest.search(/\n\n(Write each fact|ATTACHMENTS)/);
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}

function extractFacts(user: string): string {
  const content = chunkContent(user);
  const lines = content
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const spoken = lines.flatMap((l) => {
    const m = SPEAKER.exec(l);
    return m?.[1] !== undefined && m[2] !== undefined ? [{ who: m[1], what: m[2].trim() }] : [];
  });
  const picked =
    spoken.length > 0 ? spoken.slice(0, 2) : [{ who: "", what: content.slice(0, 300) }];
  const facts = picked
    .filter((f) => f.what.length > 0)
    .map((f) => {
      const assistant = /^(비서|어시스턴트|assistant)$/i.test(f.who);
      return {
        what: f.what,
        when: "N/A",
        where: "N/A",
        who: f.who === "" ? "N/A" : assistant ? "assistant" : "user",
        why: "N/A",
        fact_kind: "conversation",
        occurred_start: null,
        occurred_end: null,
        fact_type: assistant ? "assistant" : "world",
        entities: [],
        causal_relations: null,
      };
    });
  return JSON.stringify({ facts });
}

// ── consolidation: 새 사실마다 관찰 하나 ──

function consolidate(user: string): string {
  const start = user.indexOf("### New facts");
  const end = user.indexOf("### Existing observations");
  const section = start < 0 ? "" : user.slice(start, end < 0 ? undefined : end);
  const facts = [...section.matchAll(/^\[(F\d+)\]\s+(.+)$/gm)].flatMap((m) => {
    const id = m[1];
    const line = m[2];
    if (id === undefined || line === undefined) return [];
    // "사실 | When: ... | Involving: ... (mentioned_at=...)"에서 사실 부분만
    const text =
      line
        .replace(/\s*\((mentioned_at|occurred_start|occurred_end)=[^)]*\)\s*$/, "")
        .split(" | ")[0]
        ?.trim() ?? "";
    return [
      {
        fact_id: id,
        about: text.slice(0, 40),
        kind: "lasting",
        existing: [],
        adds: text === "" ? "no" : "yes",
        new: text === "" ? [] : [text],
        same_as_fact: null,
      },
    ];
  });
  return JSON.stringify({ facts, deletes: [] });
}

// ── reflect: 스키마를 채워 도구 인자를 만든다 ──

interface Ctx {
  question: string;
  answer: string;
  defs: Json;
}

function resolve(schema: unknown, defs: Json): Json {
  if (!isObj(schema)) return {};
  const ref = schema["$ref"];
  if (typeof ref === "string" && ref.startsWith("#/$defs/")) {
    const target = defs[ref.slice("#/$defs/".length)];
    return isObj(target) ? target : {};
  }
  return schema;
}

function fill(schemaIn: unknown, name: string, ctx: Ctx): unknown {
  const schema = resolve(schemaIn, ctx.defs);
  const anyOf = schema["anyOf"];
  if (Array.isArray(anyOf)) {
    const options = anyOf.map((o) => resolve(o, ctx.defs));
    const nonNull = options.find((o) => o["type"] !== "null");
    const nullable = options.some((o) => o["type"] === "null");
    // 선택 인자(nullable)는 질의/답변처럼 꼭 필요한 것만 채운다
    if (nullable && !["query", "answer", "markdown"].includes(name)) return null;
    return nonNull === undefined ? null : fill(nonNull, name, ctx);
  }
  const en = schema["enum"];
  if (Array.isArray(en) && en.length > 0) return en[0];
  if ("const" in schema) return schema["const"];
  switch (schema["type"]) {
    case "object": {
      const props = isObj(schema["properties"]) ? schema["properties"] : {};
      return Object.fromEntries(Object.entries(props).map(([k, v]) => [k, fill(v, k, ctx)]));
    }
    case "array":
      return [];
    case "boolean":
      return true;
    case "integer":
    case "number":
      return typeof schema["default"] === "number" ? schema["default"] : 5;
    case "string":
      if (name === "query" || name === "search_query") return ctx.question;
      if (name === "answer" || name === "markdown") return ctx.answer;
      if (name === "reason") return "mock";
      return typeof schema["default"] === "string" ? schema["default"] : "";
    default:
      return null;
  }
}

/** 도구 결과에 나온 기억 텍스트로 답을 만든다 (없으면 정해진 문장) */
function answerFrom(messages: Msg[], question: string): string {
  const evidence = messages
    .filter((m) => m.role === "user" && m.text.startsWith("Result of `"))
    .map((m) => m.text)
    .join("\n");
  const texts = [...evidence.matchAll(/"text":\s*"((?:[^"\\]|\\.)+)"/g)]
    .map((m) => {
      try {
        return String(JSON.parse(`"${m[1] ?? ""}"`));
      } catch {
        return m[1] ?? "";
      }
    })
    .filter((t) => t.trim().length > 0);
  const unique = [...new Set(texts)].slice(0, 3);
  return unique.length > 0
    ? `기억에 따르면 다음과 같습니다.\n\n${unique.map((t) => `- ${t}`).join("\n")}`
    : `"${question}"에 대한 기억을 찾지 못했습니다.`;
}

function reflectTurn(body: Json, messages: Msg[], lastUser: string): string | null {
  const rf = body["response_format"];
  if (!isObj(rf) || rf["type"] !== "json_schema" || !isObj(rf["json_schema"])) return null;
  const schema = rf["json_schema"]["schema"];
  if (!isObj(schema)) return null;
  const firstUser = messages.find((m) => m.role === "user")?.text ?? "";
  const question = firstUser.split(/\n\n(Call `|Decide your next step)/)[0]?.trim() ?? firstUser;
  const ctx: Ctx = {
    question,
    answer: answerFrom(messages, question),
    defs: isObj(schema["$defs"]) ? schema["$defs"] : {},
  };

  const forced = /Call `([A-Za-z0-9_]+)` now/.exec(lastUser);
  if (forced?.[1] !== undefined) {
    const args = fill(schema, "", ctx);
    // "{"call": ...}" 모양을 요구하는 지정 호출 (as_call)
    if (
      isObj(schema["properties"]) &&
      "call" in schema["properties"] &&
      /Reply with one JSON object, \{"call"/.test(lastUser)
    ) {
      const option = pickOption(schema, [forced[1]], ctx);
      return option === null ? null : JSON.stringify({ call: option });
    }
    return JSON.stringify(args);
  }
  if (/Decide your next step/.test(lastUser)) {
    // 이미 검색은 끝났으므로 바로 마무리한다 (answer_ready → 이어서 done을 지정 호출로 받는다)
    const option = pickOption(schema, ["answer_ready", "done"], ctx);
    return option === null ? null : JSON.stringify({ call: option });
  }
  return null;
}

/** 자유 호출 스키마 {call: anyOf[{name: enum[x], arguments}]}에서 선호 순서대로 하나를 고른다 */
function pickOption(
  schema: Json,
  prefer: string[],
  ctx: Ctx,
): { name: string; arguments: unknown } | null {
  const props = isObj(schema["properties"]) ? schema["properties"] : {};
  const call = resolve(props["call"], ctx.defs);
  const rawOptions = Array.isArray(call["anyOf"]) ? call["anyOf"] : [call];
  const options = rawOptions
    .map((o) => resolve(o, ctx.defs))
    .flatMap((o) => {
      const p = isObj(o["properties"]) ? o["properties"] : {};
      const nameSchema = resolve(p["name"], ctx.defs);
      const en = nameSchema["enum"];
      const name = Array.isArray(en) && typeof en[0] === "string" ? en[0] : undefined;
      return name === undefined ? [] : [{ name, args: p["arguments"] }];
    });
  const chosen =
    prefer.map((n) => options.find((o) => o.name === n)).find((o) => o !== undefined) ?? options[0];
  if (chosen === undefined) return null;
  return { name: chosen.name, arguments: fill(chosen.args, "", ctx) };
}

export function hindsightReply(body: Record<string, unknown>): string | null {
  const messages = messagesOf(body);
  const system = messages.find((m) => m.role === "system")?.text ?? "";
  const users = messages.filter((m) => m.role === "user");
  const lastUser = users.at(-1)?.text ?? "";
  const allUser = users.map((m) => m.text).join("\n");

  if (allUser.includes("Extract facts from the following chunk")) return extractFacts(allUser);
  if (system.startsWith("You keep a long-term memory")) return consolidate(allUser);
  if (allUser.includes("You reconcile long-term memory observations"))
    return JSON.stringify({ action: "keep", reason: "mock", text: "" });
  const reflect = reflectTurn(body, messages, lastUser);
  if (reflect !== null) return reflect;

  console.warn(
    `[mock-llm] hindsight: unknown json request (system: ${JSON.stringify(system.slice(0, 80))}, user: ${JSON.stringify(lastUser.slice(-120))})`,
  );
  return null;
}
