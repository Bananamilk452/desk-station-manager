import { parseMarkdownAst } from "@desk/markdown/mdast";
import type { PhrasingContent, RootContent, Table } from "mdast";
import { parse as parseYaml } from "yaml";

// 마크다운 → docrunner `docx_create`/`pdf_create` JSON 스펙 (T6.34, ADR 029, 033) 🔒
// raw HTML은 해석하지 않고 버린다. 이미지는 파일 볼륨 안의 경로만 (resolveImage가 검증), 원격 이미지는 가져오지 않는다.

export const MAX_DOC_MARKDOWN = 500_000;
const MAX_ELEMENTS = 4000;
const MAX_TEXT = 19_000;

export interface DocMeta {
  title?: string;
  author?: string;
  pageSize?: "A4" | "letter";
}

export interface ConvertOptions extends DocMeta {
  /** 마크다운 이미지 경로 → 파일 볼륨 기준 상대 경로. 쓸 수 없으면 null (그 이미지는 빠진다) */
  resolveImage: (src: string) => Promise<string | null>;
}

type Inline = { text: string; bold?: boolean; italic?: boolean };

export interface PdfSpec {
  title?: string;
  author?: string;
  page_size: "A4" | "letter";
  page_numbers: boolean;
  elements: Array<Record<string, unknown>>;
}

export interface DocxSpec {
  footer_page_numbers: boolean;
  blocks: Array<Record<string, unknown>>;
}

export interface Converted {
  pdf: PdfSpec;
  docx: DocxSpec;
  /** 빠진 것 (원격 이미지, raw HTML 등) 안내 */
  skipped: string[];
}

function inlines(
  nodes: PhrasingContent[],
  style: { bold?: boolean; italic?: boolean } = {},
): Inline[] {
  const out: Inline[] = [];
  for (const n of nodes) {
    switch (n.type) {
      case "text":
        out.push({ text: n.value, ...style });
        break;
      case "strong":
        out.push(...inlines(n.children, { ...style, bold: true }));
        break;
      case "emphasis":
        out.push(...inlines(n.children, { ...style, italic: true }));
        break;
      case "delete":
        out.push(...inlines(n.children, style));
        break;
      case "inlineCode":
        out.push({ text: n.value, ...style });
        break;
      case "break":
        out.push({ text: "\n", ...style });
        break;
      case "link": {
        const label = inlines(n.children, style);
        out.push(...label);
        const text = label.map((l) => l.text).join("");
        if (n.url !== text && /^(https?:|mailto:)/.test(n.url))
          out.push({ text: ` (${n.url})`, ...style });
        break;
      }
      // html, image(인라인은 블록 단계에서 처리), footnoteReference 등은 텍스트로 넣지 않는다
      default:
        break;
    }
  }
  return out;
}

const plain = (xs: Inline[]) =>
  xs
    .map((x) => x.text)
    .join("")
    .slice(0, MAX_TEXT);

/** reportlab 문단 마크업 (`<b>`, `<i>`, `<br/>`). 글자 & < >는 이스케이프한다 */
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function toReportlab(xs: Inline[]): string {
  return xs
    .map((x) => {
      let t = esc(x.text).replace(/\n/g, "<br/>");
      if (x.italic === true) t = `<i>${t}</i>`;
      if (x.bold === true) t = `<b>${t}</b>`;
      return t;
    })
    .join("")
    .slice(0, MAX_TEXT);
}

function cellText(cell: Table["children"][number]["children"][number]): string {
  return plain(inlines(cell.children)).replace(/\n/g, " ");
}

/** 목록 항목을 줄 하나로 (하위 목록은 들여쓰기 접두사로 펼친다) */
function listItems(node: Extract<RootContent, { type: "list" }>, depth = 0): string[] {
  const out: string[] = [];
  for (const item of node.children) {
    const texts: string[] = [];
    for (const c of item.children) {
      if (c.type === "paragraph") texts.push(plain(inlines(c.children)));
      else if (c.type === "list") {
        if (texts.length > 0) out.push(`${"  ".repeat(depth)}${texts.join(" ")}`);
        texts.length = 0;
        out.push(...listItems(c, depth + 1));
      }
    }
    if (texts.length > 0) {
      const check = item.checked === true ? "☑ " : item.checked === false ? "☐ " : "";
      out.push(`${"  ".repeat(depth)}${check}${texts.join(" ")}`);
    }
  }
  return out;
}

export async function markdownToSpecs(markdown: string, opts: ConvertOptions): Promise<Converted> {
  if (markdown.length > MAX_DOC_MARKDOWN) throw new Error("문서가 너무 깁니다 (500KB 초과)");
  const tree = parseMarkdownAst(markdown);
  const pdf: PdfSpec["elements"] = [];
  const docx: DocxSpec["blocks"] = [];
  const skipped: string[] = [];
  let title = opts.title;

  const image = async (src: string) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith("//")) {
      skipped.push(`원격 이미지는 넣지 않습니다: ${src.slice(0, 80)}`);
      return;
    }
    const rel = await opts.resolveImage(decodeURI(src));
    if (rel === null) {
      skipped.push(`이미지를 찾을 수 없습니다: ${src.slice(0, 80)}`);
      return;
    }
    pdf.push({ type: "image", path: rel, width: 400 });
    docx.push({ type: "image", path: rel, width_mm: 150 });
  };

  const visit = async (node: RootContent) => {
    if (pdf.length > MAX_ELEMENTS) throw new Error("문서 요소가 너무 많습니다");
    switch (node.type) {
      case "yaml": {
        try {
          const fm: unknown = parseYaml(node.value);
          if (
            title === undefined &&
            fm !== null &&
            typeof fm === "object" &&
            "title" in fm &&
            typeof fm.title === "string"
          )
            title = fm.title;
        } catch {
          // 잘못된 프론트매터는 무시
        }
        break;
      }
      case "heading": {
        const xs = inlines(node.children);
        pdf.push({ type: "heading", text: toReportlab(xs), level: Math.min(3, node.depth) });
        docx.push({ type: "heading", text: plain(xs), level: Math.min(9, node.depth) });
        break;
      }
      case "paragraph": {
        // 문단 안의 이미지는 블록으로 뺀다
        const imgs = node.children.filter((c) => c.type === "image");
        const rest = node.children.filter((c) => c.type !== "image");
        const xs = inlines(rest);
        if (plain(xs).trim() !== "") {
          pdf.push({ type: "paragraph", text: toReportlab(xs) });
          docx.push({
            type: "paragraph",
            runs: xs
              .map((x) => ({
                text: x.text.slice(0, MAX_TEXT),
                ...(x.bold === true ? { bold: true } : {}),
                ...(x.italic === true ? { italic: true } : {}),
              }))
              .slice(0, 1000),
          });
        }
        for (const im of imgs) if (im.type === "image") await image(im.url);
        break;
      }
      case "list": {
        const items = listItems(node).slice(0, 2000);
        docx.push({ type: node.ordered === true ? "numbered_list" : "bullet_list", items });
        items.forEach((t, i) => {
          const bullet = node.ordered === true ? `${(node.start ?? 1) + i}. ` : "• ";
          pdf.push({ type: "paragraph", text: toReportlab([{ text: `${bullet}${t}` }]) });
        });
        break;
      }
      case "table": {
        const rows = node.children
          .slice(0, 5000)
          .map((r) => r.children.slice(0, 100).map(cellText));
        const [head, ...body] = rows;
        pdf.push({ type: "table", rows, header: true });
        docx.push({ type: "table", ...(head === undefined ? {} : { header: head }), rows: body });
        break;
      }
      case "code": {
        const text = node.value.slice(0, MAX_TEXT);
        pdf.push({ type: "paragraph", text: toReportlab([{ text }]) });
        docx.push({ type: "paragraph", text });
        break;
      }
      case "blockquote":
        for (const c of node.children) {
          if (c.type === "paragraph") {
            const xs = [{ text: "“ " }, ...inlines(c.children)];
            pdf.push({ type: "paragraph", text: toReportlab(xs) });
            docx.push({ type: "paragraph", text: plain(xs) });
          } else await visit(c);
        }
        break;
      case "html":
        skipped.push("HTML은 해석하지 않습니다");
        break;
      case "thematicBreak":
      default:
        break;
    }
  };
  for (const node of tree.children) await visit(node);

  return {
    pdf: {
      ...(title === undefined ? {} : { title: title.slice(0, 500) }),
      ...(opts.author === undefined ? {} : { author: opts.author.slice(0, 500) }),
      page_size: opts.pageSize ?? "A4",
      page_numbers: true,
      elements: pdf.length === 0 ? [{ type: "paragraph", text: "" }] : pdf,
    },
    docx: {
      footer_page_numbers: true,
      blocks: [
        ...(title === undefined ? [] : [{ type: "heading", text: title.slice(0, 500), level: 0 }]),
        ...docx,
      ],
    },
    skipped: [...new Set(skipped)],
  };
}
