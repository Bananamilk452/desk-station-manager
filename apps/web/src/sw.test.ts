import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { injectPrecache } from "../build/sw-precache.ts";

// public/sw.js를 가짜 Service Worker 전역(self, caches, fetch)에서 실행해 캐시 정책을 확인한다 (T9.1).

const SOURCE = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const ORIGIN = "https://desk.test";

type Listener = (event: Record<string, unknown>) => void;

interface FakeRequest {
  url: string;
  method: string;
  mode: string;
  headers: Headers;
}

function req(path: string, init: Partial<Omit<FakeRequest, "url">> = {}): FakeRequest {
  return {
    url: new URL(path, ORIGIN).href,
    method: init.method ?? "GET",
    mode: init.mode ?? "cors",
    headers: init.headers ?? new Headers(),
  };
}

/** 같은 origin 응답 (Node의 Response는 type이 "default") */
function basic(res: Response): Response {
  Object.defineProperty(res, "type", { value: "basic" });
  return res;
}

/** addEventListener만 있는 이벤트 대상 */
function emitter() {
  const handlers = new Map<string, Array<() => void>>();
  return {
    addEventListener: (type: string, fn: () => void) =>
      void handlers.set(type, [...(handlers.get(type) ?? []), fn]),
    emit: (type: string) => {
      for (const fn of handlers.get(type) ?? []) fn();
    },
  };
}

/** sw.js가 쓰는 만큼만 흉내 낸 IndexedDB (open/put/get/delete) */
function fakeIndexedDB() {
  const data = new Map<string, unknown>();
  const stores = new Set<string>();
  const db = {
    objectStoreNames: { contains: (n: string) => stores.has(n) },
    createObjectStore: (n: string) => void stores.add(n),
    close: () => undefined,
    transaction: () => {
      const ev = emitter();
      const tx = {
        addEventListener: ev.addEventListener,
        objectStore: () => ({
          put: (v: unknown, k: string) => {
            data.set(k, v);
            return { result: k };
          },
          get: (k: string) => ({ result: data.get(k) }),
          delete: (k: string) => {
            data.delete(k);
            return { result: undefined };
          },
        }),
      };
      setTimeout(() => ev.emit("complete"), 0);
      return tx;
    },
  };
  const indexedDB = {
    open: () => {
      const ev = emitter();
      setTimeout(() => {
        ev.emit("upgradeneeded");
        ev.emit("success");
      }, 0);
      return { result: db, addEventListener: ev.addEventListener };
    },
  };
  return { data, indexedDB };
}

const shareReq = (form: FormData) => ({
  ...req("/share-target", { method: "POST", mode: "navigate" }),
  formData: async () => form,
});

function loadSw(build: { version: string; shell: string[] } | null) {
  const code = build === null ? SOURCE : injectPrecache(SOURCE, build);
  const idb = fakeIndexedDB();
  const listeners = new Map<string, Listener>();
  const store = new Map<string, Map<string, Response>>();
  const keyOf = (r: FakeRequest | string) =>
    typeof r === "string" ? new URL(r, ORIGIN).href : r.url;

  const fetchMock = vi.fn<(r: FakeRequest | string) => Promise<Response>>(async (r) => {
    const url = new URL(keyOf(r));
    return basic(new Response(`body of ${url.pathname}`, { status: 200 }));
  });
  const cacheFor = (name: string) => {
    let m = store.get(name);
    if (m === undefined) {
      m = new Map();
      store.set(name, m);
    }
    const map = m;
    return {
      match: async (r: FakeRequest | string) => map.get(keyOf(r))?.clone(),
      put: async (r: FakeRequest | string, res: Response) => void map.set(keyOf(r), res),
      addAll: async (reqs: FakeRequest[]) => {
        for (const r of reqs) {
          const res = await fetchMock(r);
          if (!res.ok) throw new Error("addAll failed");
          map.set(keyOf(r), res);
        }
      },
    };
  };
  const caches = {
    open: async (name: string) => cacheFor(name),
    keys: async () => [...store.keys()],
    delete: async (name: string) => store.delete(name),
  };
  class SwRequest {
    url: string;
    method = "GET";
    mode = "cors";
    headers = new Headers();
    cache: string | undefined;
    constructor(u: string, init?: { cache?: string }) {
      this.url = new URL(u, ORIGIN).href;
      this.cache = init?.cache;
    }
  }
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    skipWaiting: vi.fn<() => void>(),
    clients: {
      claim: vi.fn<() => Promise<void>>(async () => undefined),
      matchAll: vi.fn<() => Promise<unknown[]>>(async () => []),
      openWindow: vi.fn<(url: string) => Promise<void>>(async () => undefined),
    },
    registration: { showNotification: vi.fn<() => Promise<void>>(async () => undefined) },
  };
  runInNewContext(code, {
    self,
    caches,
    fetch: fetchMock,
    Request: SwRequest,
    URL,
    Headers,
    Response,
    indexedDB: idb.indexedDB,
  });

  /** 이벤트를 보내고 respondWith/waitUntil 결과를 기다린다 */
  const dispatch = async (type: string, extra: Record<string, unknown> = {}) => {
    const waits: Array<Promise<unknown>> = [];
    let response: Promise<Response> | undefined;
    const event = {
      ...extra,
      waitUntil: (p: Promise<unknown>) => waits.push(p),
      respondWith: (p: Promise<Response>) => {
        response = p;
      },
    };
    listeners.get(type)?.(event);
    const res = response === undefined ? undefined : await response;
    await Promise.all(waits);
    return res;
  };
  return { self, store, fetchMock, dispatch, idb };
}

const BUILD = { version: "v2", shell: ["assets/index-a.js", "assets/index-a.css"] };

describe("service worker (dev, no build manifest)", () => {
  it("does not intercept requests and activates immediately", async () => {
    const sw = loadSw(null);
    await sw.dispatch("install");
    expect(sw.self.skipWaiting).toHaveBeenCalled();
    const res = await sw.dispatch("fetch", { request: req("/assets/x.js") });
    expect(res).toBeUndefined();
  });
});

describe("service worker app shell cache", () => {
  it("precaches index.html and the shell files, then waits for the app to apply the update", async () => {
    const sw = loadSw(BUILD);
    await sw.dispatch("install");
    const cache = sw.store.get("desk-shell-v2");
    expect([...(cache?.keys() ?? [])].toSorted()).toEqual([
      `${ORIGIN}/assets/index-a.css`,
      `${ORIGIN}/assets/index-a.js`,
      `${ORIGIN}/index.html`,
    ]);
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
    await sw.dispatch("message", { data: { type: "SKIP_WAITING" } });
    expect(sw.self.skipWaiting).toHaveBeenCalled();
  });

  it("activate removes previous shell caches only", async () => {
    const sw = loadSw(BUILD);
    sw.store.set("desk-shell-v1", new Map());
    sw.store.set("unrelated", new Map());
    await sw.dispatch("install");
    await sw.dispatch("activate");
    expect([...sw.store.keys()].toSorted()).toEqual(["desk-shell-v2", "unrelated"]);
    expect(sw.self.clients.claim).toHaveBeenCalled();
  });

  it("never touches API, DAV, share links, non-GET or cross-origin requests", async () => {
    const sw = loadSw(BUILD);
    await sw.dispatch("install");
    for (const r of [
      req("/api/auth/me"),
      req("/api/notifications/stream"),
      req("/dav/calendars/"),
      req("/s/token123"),
      req("/assets/index-a.js", { method: "POST" }),
      req("https://cdn.example.com/x.js"),
      req("/sw.js"),
    ]) {
      expect(await sw.dispatch("fetch", { request: r })).toBeUndefined();
    }
  });

  it("navigation is network-first and falls back to the cached shell when offline", async () => {
    const sw = loadSw(BUILD);
    await sw.dispatch("install");
    const online = await sw.dispatch("fetch", { request: req("/app/mail", { mode: "navigate" }) });
    expect(await online?.text()).toBe("body of /app/mail");

    sw.fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const offline = await sw.dispatch("fetch", { request: req("/login", { mode: "navigate" }) });
    expect(await offline?.text()).toBe("body of /index.html");

    sw.fetchMock.mockResolvedValueOnce(new Response("bad gateway", { status: 502 }));
    const down = await sw.dispatch("fetch", { request: req("/", { mode: "navigate" }) });
    expect(await down?.text()).toBe("body of /index.html");
  });

  it("hashed assets are cache-first; failed responses are not cached", async () => {
    const sw = loadSw(BUILD);
    await sw.dispatch("install");
    sw.fetchMock.mockClear();

    const first = await sw.dispatch("fetch", { request: req("/assets/FilesApp-b.js") });
    expect(await first?.text()).toBe("body of /assets/FilesApp-b.js");
    const second = await sw.dispatch("fetch", { request: req("/assets/FilesApp-b.js") });
    expect(await second?.text()).toBe("body of /assets/FilesApp-b.js");
    expect(sw.fetchMock).toHaveBeenCalledTimes(1);

    sw.fetchMock.mockResolvedValueOnce(new Response("nope", { status: 404 }));
    await sw.dispatch("fetch", { request: req("/assets/old-c.js") });
    expect(sw.store.get("desk-shell-v2")?.has(`${ORIGIN}/assets/old-c.js`)).toBe(false);
  });

  it("serves cached icons while revalidating", async () => {
    const sw = loadSw(BUILD);
    await sw.dispatch("install");
    await sw.dispatch("fetch", { request: req("/icons/icon-192.png") });
    sw.fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    const res = await sw.dispatch("fetch", { request: req("/icons/icon-192.png") });
    expect(await res?.text()).toBe("body of /icons/icon-192.png");
  });
});

describe("service worker share target (T13.9)", () => {
  it("keeps the shared content in IndexedDB and redirects to /share without calling the server, even in dev", async () => {
    const sw = loadSw(null);
    const form = new FormData();
    form.set("title", "기사");
    form.set("text", "읽어 볼 것");
    form.set("url", "https://example.com/a");
    form.append("files", new File(["png"], "a.png", { type: "image/png" }));
    form.append("files", new File([], ""));
    const res = await sw.dispatch("fetch", { request: shareReq(form) });
    expect(res?.status).toBe(303);
    const loc = new URL(res?.headers.get("location") ?? "");
    expect(loc.origin).toBe(ORIGIN);
    expect(loc.pathname).toBe("/share");
    expect(sw.fetchMock).not.toHaveBeenCalled();
    const saved = sw.idb.data.get("current") as {
      id: string;
      title: string;
      text: string;
      url: string;
      files: Array<{ name: string; type: string; size: number }>;
    };
    expect(loc.searchParams.get("received")).toBe(saved.id);
    expect(saved).toMatchObject({
      title: "기사",
      text: "읽어 볼 것",
      url: "https://example.com/a",
    });
    expect(saved.files.map((f) => [f.name, f.type, f.size])).toEqual([["a.png", "image/png", 3]]);
  });

  it("redirects with an error when the request cannot be read", async () => {
    const sw = loadSw(BUILD);
    const res = await sw.dispatch("fetch", {
      request: {
        ...req("/share-target", { method: "POST", mode: "navigate" }),
        formData: async () => {
          throw new TypeError("bad body");
        },
      },
    });
    expect(res?.headers.get("location")).toBe(`${ORIGIN}/share?status=error`);
  });

  it("drops an expired share when it activates", async () => {
    const sw = loadSw(BUILD);
    sw.idb.data.set("current", {
      id: "old",
      createdAt: Date.now() - 2 * 60 * 60 * 1000,
      files: [],
    });
    await sw.dispatch("install");
    await sw.dispatch("activate");
    expect(sw.idb.data.has("current")).toBe(false);
  });
});

describe("service worker notifications", () => {
  it("only opens same-origin app paths from notification links", async () => {
    const sw = loadSw(BUILD);
    const close = vi.fn<() => void>();
    await sw.dispatch("notificationclick", {
      action: "",
      notification: { close, data: { id: "n1", link: "//evil.example/phish" } },
    });
    expect(close).toHaveBeenCalled();
    expect(sw.self.clients.openWindow).toHaveBeenCalledWith("/");
  });
});
