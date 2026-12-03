import { addressBookMultiGet, calendarMultiGet, DAVNamespaceShort, propfind } from "tsdav";

// CalDAV/CardDAV 클라이언트 (ADR 019, 020). XML 파싱은 tsdav의 propfind/multiget을 쓰고,
// 쓰기(PUT/DELETE/MKCALENDAR/MKCOL)는 상태 코드와 ETag를 정확히 다루기 위해 fetch로 직접 한다.
// 서버 응답은 외부 입력이므로 형식을 하나씩 확인해서 꺼낸다.

export type FetchFn = typeof fetch;

export interface DavCollection {
  url: string;
  displayName: string | null;
  color: string | null;
  ctag: string | null;
  syncToken: string | null;
  /** 캘린더면 지원 컴포넌트 (VEVENT 등) */
  components: string[];
  readOnly: boolean;
}

export interface DavObject {
  url: string;
  etag: string | null;
  data: string;
}

export class DavError extends Error {
  override name = "DavError";
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
  /** If-Match/If-None-Match 실패: 다른 곳에서 먼저 바뀜 */
  get conflict(): boolean {
    return this.status === 412;
  }
  get unauthorized(): boolean {
    return this.status === 401 || this.status === 403;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** xml-js compact 값에서 문자열을 꺼낸다 (`"x"`, `{ _text: "x" }`, `{ _cdata: "x" }`) */
export function textOf(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (isRecord(v)) {
    if (typeof v["_text"] === "string" || typeof v["_text"] === "number") return String(v["_text"]);
    if (typeof v["_cdata"] === "string") return v["_cdata"];
  }
  return null;
}

function hrefOf(v: unknown): string | null {
  if (isRecord(v)) {
    const h = v["href"];
    if (Array.isArray(h)) return textOf(h[0]);
    return textOf(h);
  }
  return null;
}

function keysOf(v: unknown): string[] {
  return isRecord(v) ? Object.keys(v) : [];
}

function privileges(v: unknown): string[] {
  if (!isRecord(v)) return [];
  const p = v["privilege"];
  const list = Array.isArray(p) ? p : [p];
  return list.flatMap(keysOf);
}

function components(v: unknown): string[] {
  if (!isRecord(v)) return [];
  const c = v["comp"];
  const list = Array.isArray(c) ? c : [c];
  return list.flatMap((x) => {
    if (!isRecord(x) || !isRecord(x["_attributes"])) return [];
    const name = x["_attributes"]["name"];
    return typeof name === "string" ? [name.toUpperCase()] : [];
  });
}

const COLOR = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;

export interface DavClientOptions {
  /** 서버 주소 (홈 또는 루트). 상대 href는 이 주소 기준으로 푼다 */
  serverUrl: string;
  /** 인증 헤더 (`Authorization: Basic …` 또는 내부 Radicale의 `X-Remote-User`) */
  headers: Record<string, string>;
  fetch?: FetchFn;
  timeoutMs?: number;
}

export class DavClient {
  readonly serverUrl: string;
  readonly #headers: Record<string, string>;
  readonly #fetch: FetchFn;
  readonly #timeout: number;

  constructor(opts: DavClientOptions) {
    this.serverUrl = opts.serverUrl;
    this.#headers = opts.headers;
    this.#fetch = opts.fetch ?? fetch;
    this.#timeout = opts.timeoutMs ?? 30_000;
  }

  resolve(href: string): string {
    return new URL(href, this.serverUrl).toString();
  }

  #wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof DavError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      const m = /failed: (\d{3})/.exec(msg);
      throw new DavError(
        m?.[1] === undefined ? 0 : Number(m[1]),
        `DAV 요청 실패: ${msg.slice(0, 200)}`,
      );
    }
  };

  async #raw(
    url: string,
    init: { method: string; headers?: Record<string, string>; body?: string },
  ): Promise<Response> {
    let res: Response;
    try {
      res = await this.#fetch(url, {
        method: init.method,
        ...(init.body === undefined ? {} : { body: init.body }),
        headers: { ...this.#headers, ...init.headers },
        signal: AbortSignal.timeout(this.#timeout),
        redirect: "follow",
      });
    } catch (err) {
      throw new DavError(
        0,
        `DAV 서버에 연결하지 못했습니다: ${err instanceof Error ? err.message : ""}`,
      );
    }
    return res;
  }

  /** 홈 컬렉션 URL을 찾는다: current-user-principal → calendar/addressbook-home-set */
  async discoverHome(kind: "caldav" | "carddav"): Promise<string> {
    return this.#wrap(async () => {
      const homeProp =
        kind === "caldav"
          ? `${DAVNamespaceShort.CALDAV}:calendar-home-set`
          : `${DAVNamespaceShort.CARDDAV}:addressbook-home-set`;
      // 받은 주소가 이미 홈일 수도 있으므로 principal과 home-set을 함께 묻는다
      const first = await propfind({
        url: this.serverUrl,
        props: { [`${DAVNamespaceShort.DAV}:current-user-principal`]: {}, [homeProp]: {} },
        depth: "0",
        headers: this.#headers,
        fetch: this.#fetch,
      });
      const p0 = first[0];
      if (p0 !== undefined && !p0.ok && (p0.status === 401 || p0.status === 403))
        throw new DavError(p0.status, "DAV 로그인 실패");
      const homeKey = kind === "caldav" ? "calendarHomeSet" : "addressbookHomeSet";
      const directHome = hrefOf(p0?.props?.[homeKey]);
      if (directHome !== null) return this.resolve(directHome);
      const principal = hrefOf(p0?.props?.["currentUserPrincipal"]);
      if (principal === null) return this.serverUrl;
      const second = await propfind({
        url: this.resolve(principal),
        props: { [homeProp]: {} },
        depth: "0",
        headers: this.#headers,
        fetch: this.#fetch,
      });
      const home = hrefOf(second[0]?.props?.[homeKey]);
      return home === null ? this.resolve(principal) : this.resolve(home);
    });
  }

  /** 홈 아래의 캘린더 또는 주소록 목록 */
  async listCollections(homeUrl: string, kind: "caldav" | "carddav"): Promise<DavCollection[]> {
    return this.#wrap(async () => {
      const res = await propfind({
        url: homeUrl,
        props: {
          [`${DAVNamespaceShort.DAV}:resourcetype`]: {},
          [`${DAVNamespaceShort.DAV}:displayname`]: {},
          [`${DAVNamespaceShort.CALDAV_APPLE}:calendar-color`]: {},
          [`${DAVNamespaceShort.CALENDAR_SERVER}:getctag`]: {},
          [`${DAVNamespaceShort.DAV}:sync-token`]: {},
          [`${DAVNamespaceShort.CALDAV}:supported-calendar-component-set`]: {},
          [`${DAVNamespaceShort.DAV}:current-user-privilege-set`]: {},
        },
        depth: "1",
        headers: this.#headers,
        fetch: this.#fetch,
      });
      const out: DavCollection[] = [];
      for (const r of res) {
        if (r.href === undefined || !r.ok) continue;
        const props: Record<string, unknown> = isRecord(r.props) ? r.props : {};
        const types = keysOf(props["resourcetype"]);
        const want = kind === "caldav" ? "calendar" : "addressbook";
        if (!types.includes(want)) continue;
        const comps = components(props["supportedCalendarComponentSet"]);
        if (kind === "caldav" && comps.length > 0 && !comps.includes("VEVENT")) continue;
        const privs = privileges(props["currentUserPrivilegeSet"]);
        const color = textOf(props["calendarColor"]);
        out.push({
          url: this.resolve(r.href),
          displayName: textOf(props["displayname"]),
          color: color !== null && COLOR.test(color) ? color.slice(0, 7) : null,
          ctag: textOf(props["getctag"]),
          syncToken: textOf(props["syncToken"]),
          components: comps,
          readOnly:
            privs.length > 0 &&
            !privs.some(
              (p) => p === "all" || p === "write" || p === "writeContent" || p === "bind",
            ),
        });
      }
      return out;
    });
  }

  /** 컬렉션 안 객체의 URL과 ETag (본문 없이) */
  async listEtags(collectionUrl: string): Promise<Array<{ url: string; etag: string | null }>> {
    return this.#wrap(async () => {
      const res = await propfind({
        url: collectionUrl,
        props: {
          [`${DAVNamespaceShort.DAV}:getetag`]: {},
          [`${DAVNamespaceShort.DAV}:resourcetype`]: {},
        },
        depth: "1",
        headers: this.#headers,
        fetch: this.#fetch,
      });
      const self = new URL(collectionUrl).pathname.replace(/\/$/, "");
      const out: Array<{ url: string; etag: string | null }> = [];
      for (const r of res) {
        if (r.href === undefined || !r.ok) continue;
        const url = this.resolve(r.href);
        if (new URL(url).pathname.replace(/\/$/, "") === self) continue;
        const props: Record<string, unknown> = isRecord(r.props) ? r.props : {};
        if (keysOf(props["resourcetype"]).includes("collection")) continue;
        out.push({ url, etag: textOf(props["getetag"]) });
      }
      return out;
    });
  }

  /** 여러 객체의 본문을 한 번에 가져온다. 사라진 객체는 빠진다. */
  async multiget(
    collectionUrl: string,
    kind: "caldav" | "carddav",
    urls: string[],
  ): Promise<DavObject[]> {
    if (urls.length === 0) return [];
    const out: DavObject[] = [];
    for (let i = 0; i < urls.length; i += 100) {
      const batch = urls.slice(i, i + 100).map((u) => new URL(u).pathname);
      const dataKey = kind === "caldav" ? "calendarData" : "addressData";
      const props = {
        [`${DAVNamespaceShort.DAV}:getetag`]: {},
        ...(kind === "caldav"
          ? { [`${DAVNamespaceShort.CALDAV}:calendar-data`]: {} }
          : { [`${DAVNamespaceShort.CARDDAV}:address-data`]: {} }),
      };
      let res;
      try {
        res = await (kind === "caldav" ? calendarMultiGet : addressBookMultiGet)({
          url: collectionUrl,
          props,
          objectUrls: batch,
          depth: "1",
          headers: this.#headers,
          fetch: this.#fetch,
        });
      } catch {
        // 한 객체라도 404면 tsdav가 실패한다. 이때는 하나씩 GET으로 받는다.
        for (const u of batch) {
          const one = await this.get(this.resolve(u));
          if (one !== null) out.push(one);
        }
        continue;
      }
      for (const r of res) {
        if (r.href === undefined || !r.ok) continue;
        const got: Record<string, unknown> = isRecord(r.props) ? r.props : {};
        const data = textOf(got[dataKey]);
        if (data === null) continue;
        out.push({ url: this.resolve(r.href), etag: textOf(got["getetag"]), data });
      }
    }
    return out;
  }

  async get(url: string): Promise<DavObject | null> {
    const res = await this.#raw(url, { method: "GET" });
    if (res.status === 404 || res.status === 410) return null;
    if (!res.ok) throw new DavError(res.status, `DAV GET 실패 (${res.status})`);
    return { url, etag: res.headers.get("etag"), data: await res.text() };
  }

  /**
   * 객체를 쓴다. `etag`가 있으면 그 버전일 때만(If-Match), `create`면 없을 때만(If-None-Match: *) 쓴다.
   * 412면 DavError(conflict). 새 ETag를 돌려준다 (서버가 주지 않으면 null).
   */
  async put(
    url: string,
    data: string,
    contentType: string,
    opts: { etag?: string | null; create?: boolean } = {},
  ): Promise<{ etag: string | null }> {
    const headers: Record<string, string> = { "content-type": contentType };
    if (opts.create === true) headers["if-none-match"] = "*";
    else if (opts.etag !== undefined && opts.etag !== null) headers["if-match"] = opts.etag;
    const res = await this.#raw(url, { method: "PUT", headers, body: data });
    if (!res.ok) {
      const text = (await res.text().catch(() => "")).slice(0, 200);
      throw new DavError(res.status, `DAV PUT 실패 (${res.status}) ${text}`.trim());
    }
    return { etag: res.headers.get("etag") };
  }

  async delete(url: string, etag?: string | null): Promise<void> {
    const headers: Record<string, string> = {};
    if (etag !== undefined && etag !== null) headers["if-match"] = etag;
    const res = await this.#raw(url, { method: "DELETE", headers });
    if (res.status === 404 || res.status === 410) return;
    if (!res.ok) throw new DavError(res.status, `DAV DELETE 실패 (${res.status})`);
  }

  /** 없으면 캘린더를 만든다. 이미 있으면 그대로 둔다 */
  async ensureCalendar(url: string, name: string, color: string): Promise<boolean> {
    const head = await this.#raw(url, { method: "PROPFIND", headers: { depth: "0" } });
    if (head.status === 207 || head.ok) return false;
    const body = `<?xml version="1.0" encoding="utf-8"?>
<c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/">
<d:set><d:prop><d:displayname>${xmlEscape(name)}</d:displayname><a:calendar-color>${xmlEscape(color)}</a:calendar-color>
<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>`;
    const res = await this.#raw(url, {
      method: "MKCALENDAR",
      headers: { "content-type": "application/xml; charset=utf-8" },
      body,
    });
    if (!res.ok && res.status !== 405)
      throw new DavError(res.status, `캘린더를 만들지 못했습니다 (${res.status})`);
    return true;
  }

  async ensureAddressBook(url: string, name: string): Promise<boolean> {
    const head = await this.#raw(url, { method: "PROPFIND", headers: { depth: "0" } });
    if (head.status === 207 || head.ok) return false;
    const body = `<?xml version="1.0" encoding="utf-8"?>
<d:mkcol xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav"><d:set><d:prop>
<d:resourcetype><d:collection/><card:addressbook/></d:resourcetype><d:displayname>${xmlEscape(name)}</d:displayname>
</d:prop></d:set></d:mkcol>`;
    const res = await this.#raw(url, {
      method: "MKCOL",
      headers: { "content-type": "application/xml; charset=utf-8" },
      body,
    });
    if (!res.ok && res.status !== 405)
      throw new DavError(res.status, `주소록을 만들지 못했습니다 (${res.status})`);
    return true;
  }
}

export function xmlEscape(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** 객체 파일 이름: UID에서 안전한 문자만 남긴다 (경로 구분자/점 이름 방지) */
export function objectName(uid: string, ext: "ics" | "vcf"): string {
  const safe = uid
    .replaceAll(/[^A-Za-z0-9_.@-]/g, "_")
    .replace(/^\.+/, "_")
    .slice(0, 120);
  return `${safe || "item"}.${ext}`;
}

/** 두 ETag가 같은가 (약한 비교: W/ 접두사와 따옴표 무시) */
export function sameEtag(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false;
  return bareEtag(a) === bareEtag(b);
}

function bareEtag(s: string): string {
  return s.replace(/^W\//, "").replaceAll('"', "");
}
