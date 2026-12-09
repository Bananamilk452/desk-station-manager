import { describe, expect, it } from "vitest";
import { createKdeconnectClient, describeBridgeFailure, KdeBridgeError } from "./client.ts";

// 이슈 #15: 브리지에 닿지 못한 원인(ECONNREFUSED 등)을 상태/모니터에 보인다. 토큰과 주소는 메시지에 넣지 않는다.

const TOKEN = "t".repeat(43);
const BRIDGE_URL = "http://tailscale:7690";

/** undici fetch가 던지는 모양: TypeError("fetch failed") + cause.code */
function fetchFailed(code: string): TypeError {
  return new TypeError("fetch failed", {
    cause: Object.assign(new Error(`connect ${code} 172.20.0.5:7690`), { code }),
  });
}

const failing = (err: unknown) =>
  createKdeconnectClient({
    url: BRIDGE_URL,
    token: () => TOKEN,
    fetchFn: () => Promise.reject(err instanceof Error ? err : new Error(String(err))),
  });

describe("describeBridgeFailure", () => {
  it("ECONNREFUSED는 kdeconnect를 다시 만드는 방법을 알려 준다", () => {
    const m = describeBridgeFailure(fetchFailed("ECONNREFUSED"));
    expect(m).toContain("ECONNREFUSED");
    expect(m).toContain("--force-recreate kdeconnect");
  });
  it("이름을 못 찾으면 tailscale 컨테이너를 가리킨다", () => {
    expect(describeBridgeFailure(fetchFailed("ENOTFOUND"))).toMatch(/^tailscale.*\(ENOTFOUND\)/);
    expect(describeBridgeFailure(fetchFailed("EAI_AGAIN"))).toMatch(/^tailscale.*\(EAI_AGAIN\)/);
  });
  it("시간 초과와 알 수 없는 오류", () => {
    expect(describeBridgeFailure(new DOMException("timeout", "TimeoutError"))).toContain(
      "시간 초과",
    );
    expect(describeBridgeFailure(fetchFailed("EHOSTUNREACH"))).toContain("(EHOSTUNREACH)");
    expect(describeBridgeFailure(new Error("boom"))).toBe("kdeconnect 서비스에 연결할 수 없습니다");
  });
  it("원본 오류의 주소나 이상한 코드 값을 그대로 옮기지 않는다", () => {
    const m = describeBridgeFailure(fetchFailed("ECONNREFUSED"));
    expect(m).not.toContain("172.20.0.5");
    const weird = new TypeError("fetch failed", {
      cause: Object.assign(new Error("x"), { code: `secret ${TOKEN}` }),
    });
    expect(describeBridgeFailure(weird)).not.toContain(TOKEN);
  });
});

describe("createKdeconnectClient: 연결 실패 원인", () => {
  it("health는 원인을 돌려준다", async () => {
    const h = await failing(fetchFailed("ECONNREFUSED")).health();
    expect(h.ok).toBe(false);
    expect(h.ok ? "" : h.reason).toContain("ECONNREFUSED");
  });
  it("API 호출은 원인이 담긴 503을 던지고 토큰은 넣지 않는다", async () => {
    const err = await failing(fetchFailed("ECONNREFUSED"))
      .status()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KdeBridgeError);
    expect((err as KdeBridgeError).status).toBe(503);
    expect((err as KdeBridgeError).message).toContain("ECONNREFUSED");
    expect((err as KdeBridgeError).message).not.toContain(TOKEN);
  });
  it("브리지가 떠 있어도 kdeconnectd가 아직이면 이유를 알린다", async () => {
    const c = createKdeconnectClient({
      url: BRIDGE_URL,
      token: () => TOKEN,
      fetchFn: () => Promise.resolve(Response.json({ ok: true, daemon: false })),
    });
    expect(await c.health()).toEqual({
      ok: false,
      reason: "kdeconnectd가 아직 시작되지 않았습니다",
    });
    const ok = createKdeconnectClient({
      url: BRIDGE_URL,
      token: () => TOKEN,
      fetchFn: () => Promise.resolve(Response.json({ ok: true, daemon: true })),
    });
    expect(await ok.health()).toEqual({ ok: true });
  });
});
