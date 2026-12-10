import type { Element, Root as HastRoot, RootContent } from "hast";
import type { Image, Link, PhrasingContent, Root as MdastRoot, Text } from "mdast";
import { createContext, createElement, useContext, useMemo, useState, type ReactNode } from "react";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import rehypeSanitize, { defaultSchema, type Options as SanitizeSchema } from "rehype-sanitize";
import { unified } from "unified";
import { SKIP, visit } from "unist-util-visit";
import { parseWikilinkInner } from "./parse.ts";
import { completeStreamingMarkdown } from "./streaming.ts";

// 마크다운 → React (T2.20 퀵룩, T2.26 notes 미리보기).
// unified/remark로 파싱하고 rehype-sanitize로 정화한 hast를 JSX로 바꾼다. dangerouslySetInnerHTML은 쓰지 않는다.
// 원문 HTML은 렌더링하지 않는다 (remark-rehype 기본값: allowDangerousHtml=false).

const WIKI_PROTOCOL = "wikilink";
const WIKILINK = /(!?)\[\[([^[\]\n]{1,300})\]\]/g;

/** `[[...]]`을 링크/이미지 노드로 바꾸는 remark 플러그인 (코드 안은 text 노드가 아니라서 자동으로 제외된다) */
export function remarkWikilinks() {
  return (tree: MdastRoot) => {
    visit(tree, "text", (node: Text, index, parent) => {
      if (parent === undefined || index === undefined) return undefined;
      const value = node.value;
      WIKILINK.lastIndex = 0;
      if (!WIKILINK.test(value)) return undefined;
      WIKILINK.lastIndex = 0;
      const out: PhrasingContent[] = [];
      let last = 0;
      for (const m of value.matchAll(WIKILINK)) {
        const start = m.index;
        const link = parseWikilinkInner(m[2] ?? "", m[1] === "!");
        if (link === null) continue;
        if (start > last) out.push({ type: "text", value: value.slice(last, start) });
        const url = `${WIKI_PROTOCOL}:${encodeURIComponent(link.target)}${link.heading === null ? "" : `#${encodeURIComponent(link.heading)}`}`;
        const label =
          link.alias ?? (link.heading === null ? link.target : `${link.target} › ${link.heading}`);
        if (link.embed) {
          const img: Image = {
            type: "image",
            url,
            alt: link.alias ?? link.target,
            data: { hProperties: { dataWikilink: link.target } },
          };
          out.push(img);
        } else {
          const a: Link = {
            type: "link",
            url,
            children: [{ type: "text", value: label }],
            data: { hProperties: { dataWikilink: link.target, className: ["wikilink"] } },
          };
          out.push(a);
        }
        last = start + m[0].length;
      }
      if (last < value.length) out.push({ type: "text", value: value.slice(last) });
      parent.children.splice(index, 1, ...out);
      return [SKIP, index + out.length];
    });
  };
}

const schema: SanitizeSchema = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.["href"] ?? []), WIKI_PROTOCOL],
    src: [...(defaultSchema.protocols?.["src"] ?? []), WIKI_PROTOCOL],
  },
  attributes: {
    ...defaultSchema.attributes,
    a: [...(defaultSchema.attributes?.["a"] ?? []), "dataWikilink", ["className", "wikilink"]],
    img: [...(defaultSchema.attributes?.["img"] ?? []), "dataWikilink"],
    code: [...(defaultSchema.attributes?.["code"] ?? []), ["className", /^language-/]],
  },
};

const processor = unified()
  .use(remarkParse)
  .use(remarkFrontmatter, ["yaml"])
  .use(remarkGfm)
  .use(remarkWikilinks)
  .use(remarkRehype)
  .use(rehypeSanitize, schema);

export function markdownToHast(source: string): HastRoot {
  const mdast = processor.parse(source);
  return processor.runSync(mdast);
}

const NO_CARET = new Set(["pre", "table", "hr", "img", "input", "br"]);

/** 스트리밍 중일 때 글이 끝나는 자리에 커서를 붙인다 (정화 뒤에 넣는 고정 요소라 안전하다) */
function appendCaret(root: HastRoot): void {
  const caret: Element = {
    type: "element",
    tagName: "span",
    properties: { className: ["desk-md-caret"], ariaHidden: "true" },
    children: [],
  };
  let parent: HastRoot | Element = root;
  for (;;) {
    const last: RootContent | undefined = parent.children.findLast(
      (c) => !(c.type === "text" && c.value.trim() === ""),
    );
    if (last?.type !== "element" || NO_CARET.has(last.tagName)) break;
    if (last.children.length === 0) break;
    parent = last;
  }
  parent.children.push(caret);
}

export interface MarkdownViewProps {
  source: string;
  className?: string;
  /** `[[대상]]` 클릭 */
  onWikilink?: (target: string, heading: string | null) => void;
  /** 상대 경로 링크(`other.md`) 클릭 */
  onLocalLink?: (href: string) => void;
  /** 이미지 src(상대 경로 또는 위키 임베드 대상)를 실제 URL로 바꾼다. null이면 표시하지 않는다 */
  resolveImage?: (src: string, wiki: boolean) => string | null;
  /** 아직 생성 중인 글: 덜 닫힌 문법을 보정하고 끝에 커서를 표시한다 */
  streaming?: boolean;
}

interface Handlers {
  onWikilink?: MarkdownViewProps["onWikilink"] | undefined;
  onLocalLink?: MarkdownViewProps["onLocalLink"] | undefined;
  resolveImage?: MarkdownViewProps["resolveImage"] | undefined;
}

const HandlersContext = createContext<Handlers>({});

function decodeWiki(href: string): { target: string; heading: string | null } {
  const rest = href.slice(WIKI_PROTOCOL.length + 1);
  const [t = "", h] = rest.split("#");
  return { target: safeDecode(t), heading: h === undefined ? null : safeDecode(h) };
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

const isExternal = (href: string) => /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//");

function MdLink({
  href,
  children,
  ...rest
}: {
  href: string;
  children: ReactNode;
  [k: string]: unknown;
}) {
  const { onWikilink, onLocalLink } = useContext(HandlersContext);
  if (href.startsWith(`${WIKI_PROTOCOL}:`)) {
    const { target, heading } = decodeWiki(href);
    return (
      <a
        {...rest}
        href="#"
        className="wikilink cursor-pointer text-primary underline decoration-dotted underline-offset-2"
        onClick={(e) => {
          e.preventDefault();
          onWikilink?.(target, heading);
        }}
      >
        {children}
      </a>
    );
  }
  if (href.startsWith("#") || href === "") return <a href={href || undefined}>{children}</a>;
  if (!isExternal(href)) {
    return (
      <a
        href="#"
        className="cursor-pointer text-primary underline underline-offset-2"
        onClick={(e) => {
          e.preventDefault();
          onLocalLink?.(safeDecode(href));
        }}
      >
        {children}
      </a>
    );
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-primary underline underline-offset-2"
    >
      {children}
    </a>
  );
}

function MdImage({ src, alt }: { src: string; alt: string }) {
  const { resolveImage } = useContext(HandlersContext);
  const wiki = src.startsWith(`${WIKI_PROTOCOL}:`);
  const raw = wiki ? decodeWiki(src).target : safeDecode(src);
  // 원격 이미지는 불러오지 않는다 (CSP img-src 'self'와 일치, 추적 방지)
  const url = !wiki && isExternal(raw) ? null : (resolveImage?.(raw, wiki) ?? null);
  if (url === null) return <span className="text-muted-foreground">[이미지: {alt || raw}]</span>;
  return <img src={url} alt={alt} className="max-w-full rounded" loading="lazy" />;
}

function textOf(node: RootContent): string {
  if (node.type === "text") return node.value;
  if (node.type !== "element") return "";
  return node.children.map(textOf).join("");
}

function MdCodeBlock({
  lang,
  code,
  children,
}: {
  lang: string | null;
  code: string;
  children: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    // 보안 컨텍스트가 아니면(http) clipboard가 없다. 그때는 조용히 넘어간다
    void Promise.resolve()
      .then(() => navigator.clipboard.writeText(code))
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => undefined);
  };
  return (
    <div className="desk-md-codeblock">
      <div className="desk-md-codeblock-bar">
        <span>{lang ?? "code"}</span>
        <button type="button" onClick={copy} aria-label="코드 복사">
          {copied ? "복사됨" : "복사"}
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  );
}

const VOID = new Set(["br", "hr", "img", "input", "col", "wbr"]);
const TABLE_PARTS = new Set(["table", "thead", "tbody", "tfoot", "tr", "colgroup"]);
const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).replace(/^-/, "");

function propValue(v: unknown): string | number | boolean | null {
  if (v === null || v === undefined) return null;
  if (Array.isArray(v)) return v.join(" ");
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  return null;
}

/** 정화된 hast를 React 요소로 바꾼다 (속성 이름은 hast가 이미 React 형식: className, htmlFor, colSpan …) */
function toReact(node: RootContent, key: number): ReactNode {
  if (node.type === "text") return node.value;
  if (node.type !== "element") return null;
  const props: Record<string, unknown> = { key };
  for (const [k, v] of Object.entries(node.properties)) {
    const value = propValue(v);
    if (value === null || value === false) continue;
    if (/^data[A-Z]/.test(k)) props[`data-${kebab(k.slice(4))}`] = String(value);
    else if (/^aria[A-Z]/.test(k)) props[`aria-${kebab(k.slice(4))}`] = String(value);
    else props[k] = value;
  }
  if (node.tagName === "a") {
    return (
      <MdLink key={key} href={typeof props["href"] === "string" ? props["href"] : ""}>
        {node.children.map(toReact)}
      </MdLink>
    );
  }
  if (node.tagName === "img") {
    return (
      <MdImage
        key={key}
        src={typeof props["src"] === "string" ? props["src"] : ""}
        alt={typeof props["alt"] === "string" ? props["alt"] : ""}
      />
    );
  }
  if (node.tagName === "pre") {
    const code = node.children.find(
      (c): c is Element => c.type === "element" && c.tagName === "code",
    );
    const cls = code?.properties["className"];
    const langClass = (Array.isArray(cls) ? cls : []).find(
      (c): c is string => typeof c === "string" && c.startsWith("language-"),
    );
    return (
      <MdCodeBlock
        key={key}
        lang={langClass === undefined ? null : langClass.slice("language-".length)}
        code={node.children.map(textOf).join("").replace(/\n$/, "")}
      >
        {node.children.map(toReact)}
      </MdCodeBlock>
    );
  }
  if (node.tagName === "table") {
    return (
      <div key={key} className="desk-md-table">
        {createElement(
          "table",
          props,
          ...node.children
            .filter((c) => !(c.type === "text" && c.value.trim() === ""))
            .map(toReact),
        )}
      </div>
    );
  }
  if (node.tagName === "input") props["readOnly"] = true;
  if (VOID.has(node.tagName)) return createElement(node.tagName, props);
  // 표 요소 안의 공백 텍스트는 React가 거부한다
  const children = TABLE_PARTS.has(node.tagName)
    ? node.children.filter((c) => !(c.type === "text" && c.value.trim() === ""))
    : node.children;
  return createElement(node.tagName, props, ...children.map(toReact));
}

export function MarkdownView({
  source,
  className,
  onWikilink,
  onLocalLink,
  resolveImage,
  streaming = false,
}: MarkdownViewProps) {
  const content = useMemo(() => {
    if (!streaming) return markdownToHast(source).children.map(toReact);
    const tree = markdownToHast(completeStreamingMarkdown(source));
    appendCaret(tree);
    return tree.children.map(toReact);
  }, [source, streaming]);
  const handlers = useMemo(
    () => ({ onWikilink, onLocalLink, resolveImage }),
    [onWikilink, onLocalLink, resolveImage],
  );
  return (
    <HandlersContext.Provider value={handlers}>
      <div className={className ?? "desk-markdown"}>{content}</div>
    </HandlersContext.Provider>
  );
}
