import { createHmac, timingSafeEqual } from "node:crypto";
import createDOMPurify, { type Config } from "dompurify";
import { JSDOM } from "jsdom";

// HTML 메일 정화 (T4.5, ADR 024). 메일 HTML은 공격자가 쓴 문서로 본다.
// 1) DOMPurify(+jsdom)로 스크립트/폼/이벤트 속성/위험한 URL을 지운다.
// 2) 원격 리소스(이미지, CSS url(), background, srcset)는 기본으로 지우고 개수를 센다.
//    허용하면 서명한 gateway 프록시 주소로 바꾼다 (브라우저는 원격 서버에 직접 가지 않는다).
// 3) cid: 이미지는 같은 메일의 인라인 첨부(data: URI)로 바꾼다.
// 렌더링은 웹의 sandboxed iframe(스크립트 불가) + CSP가 한 번 더 막는다.

export interface SanitizeOptions {
  /** view: 받은 메일 표시, compose: 보낼 메일(원격 이미지는 그대로 둔다) */
  mode: "view" | "compose";
  /** 원격 이미지를 프록시로 보여 줄까 (view 전용) */
  allowRemote?: boolean;
  /** 원격 URL → 프록시 주소. 서명 키가 없으면 null을 돌려준다 */
  proxy?: (url: string) => string | null;
  /** cid → data: URI. 없으면 null */
  cid?: (cid: string) => string | null;
}

export interface SanitizeResult {
  html: string;
  /** 차단한 원격 리소스 수 */
  blockedRemote: number;
}

const FORBID_TAGS = [
  "script",
  "noscript",
  "template",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "portal",
  "form",
  "input",
  "button",
  "select",
  "option",
  "optgroup",
  "textarea",
  "datalist",
  "output",
  "base",
  "meta",
  "link",
  "svg",
  "math",
  "audio",
  "video",
  "source",
  "track",
  "picture",
  "dialog",
  "slot",
];

const FORBID_ATTR = ["action", "formaction", "srcdoc", "ping", "xlink:href", "srcset", "sizes"];

const URL_ATTRS = new Set(["href", "src", "background", "poster", "cite", "longdesc", "usemap"]);

/** data: 이미지로 허용하는 형식 (SVG는 스크립트를 품을 수 있어 뺀다) */
const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp|bmp|avif);base64,[a-z0-9+/=\s]+$/i;
const MAX_DATA_URI = 5 * 1024 * 1024;

export function isRemoteUrl(url: string): boolean {
  return /^(https?:)?\/\//i.test(url.trim());
}

function absoluteRemote(url: string): string | null {
  const v = url.trim();
  const full = v.startsWith("//") ? `https:${v}` : v;
  try {
    const u = new URL(full);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

interface Ctx {
  opts: SanitizeOptions;
  blocked: number;
}

/** 이미지 자리의 URL 하나를 처리한다. 쓸 값을 돌려주고, 지워야 하면 null */
function imageUrl(raw: string, ctx: Ctx): string | null {
  const v = raw.trim();
  if (v === "") return null;
  if (/^cid:/i.test(v)) {
    const id = decodeURIComponent(v.slice(4)).replace(/^<|>$/g, "");
    return ctx.opts.cid?.(id) ?? null;
  }
  if (/^data:/i.test(v)) return DATA_IMAGE.test(v) && v.length <= MAX_DATA_URI ? v : null;
  if (isRemoteUrl(v)) {
    if (ctx.opts.mode === "compose") return absoluteRemote(v);
    const abs = absoluteRemote(v);
    if (abs !== null && ctx.opts.allowRemote === true && ctx.opts.proxy !== undefined) {
      const proxied = ctx.opts.proxy(abs);
      if (proxied !== null) return proxied;
    }
    ctx.blocked++;
    return null;
  }
  return null;
}

function linkUrl(raw: string): string | null {
  const v = raw.trim();
  if (/^mailto:|^tel:/i.test(v)) return /[\r\n\0]/.test(v) ? null : v;
  if (/^#[\w-]{0,100}$/.test(v)) return v;
  return absoluteRemote(v);
}

/**
 * CSS 안의 원격 리소스를 처리한다. `@import`, `@font-face`, `image-set()`, `expression()`, `behavior`,
 * `-moz-binding`은 통째로 없앤다.
 */
export function rewriteCss(css: string, ctx: Ctx): string {
  // CSS 이스케이프를 먼저 풀어 `u\72l(`, `\75rl(` 같은 우회를 url(로 되돌린 뒤 검사한다. 남은 백슬래시는 지운다.
  let out = css
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/\\(.)/gs, "$1")
    .replaceAll("\\", "");
  // oxlint-disable-next-line no-control-regex
  out = out.replace(/[\u0000-\u0008\u000b\u000e-\u001f]/g, "");
  out = out.replace(/@import[^;]*;?/gi, () => {
    if (ctx.opts.mode === "view") ctx.blocked++;
    return "";
  });
  out = out.replace(/@font-face\s*\{[^}]*\}/gi, "");
  out = out.replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (_m, _q: string, url: string) => {
    const next = imageUrl(url, ctx);
    return next === null ? "none" : `url("${next.replaceAll('"', "%22")}")`;
  });
  out = out.replace(/(-webkit-)?image-set\s*\([^)]*\)/gi, () => {
    if (ctx.opts.mode === "view") ctx.blocked++;
    return "none";
  });
  out = out.replace(/expression\s*\(|behavior\s*:|-moz-binding\s*:|javascript:/gi, "");
  return out;
}

function purifyConfig(): Config {
  return {
    USE_PROFILES: { html: true },
    FORBID_TAGS,
    FORBID_ATTR,
    ADD_ATTR: ["target"],
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    // URL은 훅에서 직접 판단한다. 여기서는 형태만 걸러 낸다.
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|cid|data):|#|\/\/)/i,
    KEEP_CONTENT: true,
    WHOLE_DOCUMENT: false,
    SANITIZE_DOM: true,
  };
}

/** HTML 메일 본문을 정화한다. 결과는 iframe srcdoc의 body에 넣는 조각이다. */
export function sanitizeHtml(dirty: string, opts: SanitizeOptions): SanitizeResult {
  // jsdom 창은 요청마다 새로 만든다 (훅/상태가 요청 사이에 섞이지 않게).
  const { window } = new JSDOM("<!doctype html><html><body></body></html>");
  try {
    const purify = createDOMPurify(window);
    const ctx: Ctx = { opts, blocked: 0 };

    purify.addHook("uponSanitizeAttribute", (_node, data) => {
      const name = data.attrName.toLowerCase();
      if (name.startsWith("on")) data.keepAttr = false;
    });

    purify.addHook("afterSanitizeAttributes", (node) => {
      // 반복 중에 속성을 지우므로 복사본으로 돈다
      for (const attr of Array.from(node.attributes)) {
        const name = attr.name.toLowerCase();
        if (!URL_ATTRS.has(name)) continue;
        const tag = node.nodeName.toLowerCase();
        let next: string | null;
        if (name === "href" && (tag === "a" || tag === "area")) next = linkUrl(attr.value);
        else if (name === "src" && tag === "img") next = imageUrl(attr.value, ctx);
        else if (name === "background") next = imageUrl(attr.value, ctx);
        else next = null;
        if (next === null) {
          node.removeAttribute(attr.name);
          if (name === "src" && tag === "img") node.setAttribute("data-desk-blocked", "1");
        } else node.setAttribute(attr.name, next);
      }
      const style = node.getAttribute("style");
      if (style !== null) {
        const css = rewriteCss(style, ctx);
        if (css.trim() === "") node.removeAttribute("style");
        else node.setAttribute("style", css);
      }
      const tag = node.nodeName.toLowerCase();
      if ((tag === "a" || tag === "area") && node.hasAttribute("href")) {
        const href = node.getAttribute("href") ?? "";
        if (!href.startsWith("#")) {
          node.setAttribute("target", "_blank");
          node.setAttribute("rel", "noopener noreferrer");
        }
      } else node.removeAttribute("target");
    });

    const body = purify.sanitize(dirty, { ...purifyConfig(), RETURN_DOM: true });
    for (const el of body.querySelectorAll("style")) {
      el.textContent = rewriteCss(el.textContent, ctx);
    }
    return { html: body.innerHTML, blockedRemote: ctx.blocked };
  } finally {
    window.close();
  }
}

const ESC: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC[c] ?? c);
}

/** 평문 메일 → HTML (링크만 살린다). 결과도 sanitizeHtml을 거친다. */
export function textToHtml(text: string): string {
  const escaped = escapeHtml(text);
  const linked = escaped.replace(
    /\bhttps?:\/\/[^\s<>"']{1,2000}/g,
    (url) => `<a href="${url}">${url}</a>`,
  );
  return `<div style="white-space: pre-wrap; word-break: break-word">${linked}</div>`;
}

/** HTML → 평문 (미리보기, 보낼 메일의 text/plain 부분) */
export function htmlToText(html: string): string {
  const { window } = new JSDOM("<!doctype html><html><body></body></html>");
  try {
    const doc = window.document;
    const body = doc.body;
    body.innerHTML = html;
    // querySelectorAll은 정적 목록이라 반복 중에 바꿔도 된다
    for (const el of body.querySelectorAll("script,style,head,title")) el.remove();
    for (const br of body.querySelectorAll("br")) br.replaceWith(doc.createTextNode("\n"));
    for (const el of body.querySelectorAll("p,div,li,tr,h1,h2,h3,h4,h5,h6,blockquote")) {
      el.append(doc.createTextNode("\n"));
    }
    return (body.textContent ?? "")
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  } finally {
    window.close();
  }
}

/** 미리보기 한 줄 (목록용) */
export function snippetOf(text: string): string {
  return text.replace(/^>.*$/gm, "").replace(/\s+/g, " ").trim().slice(0, 200);
}

// ── 원격 이미지 프록시 서명 (ADR 024) ──

export function signProxyUrl(url: string, key: Buffer): string {
  return createHmac("sha256", key).update(url).digest("base64url").slice(0, 43);
}

export function verifyProxySignature(url: string, sig: string, key: Buffer): boolean {
  const expected = Buffer.from(signProxyUrl(url, key));
  const got = Buffer.from(sig);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

export const PROXY_PATH = "/api/modules/mail/proxy";

export function proxyUrlFor(url: string, key: Buffer): string {
  return `${PROXY_PATH}?u=${encodeURIComponent(url)}&s=${signProxyUrl(url, key)}`;
}
