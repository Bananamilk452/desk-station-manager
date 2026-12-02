import type { Element, Root, RootContent } from "hast";
import { describe, expect, it } from "vitest";
import { markdownToHast } from "./render.tsx";

// 🔒 마크다운 렌더링 정화: 원문 HTML, 위험한 URL은 결과에 남지 않는다.

function elements(node: Root | RootContent, out: Element[] = []): Element[] {
  if (node.type === "element") out.push(node);
  if ("children" in node) for (const c of node.children) elements(c, out);
  return out;
}

describe("markdownToHast", () => {
  it("위키링크를 링크로, 임베드를 이미지로 바꾼다", () => {
    const els = elements(markdownToHast("[[노트|별칭]] ![[그림.png]]"));
    const a = els.find((e) => e.tagName === "a");
    expect(a?.properties["href"]).toBe(`wikilink:${encodeURIComponent("노트")}`);
    expect(a?.properties["dataWikilink"]).toBe("노트");
    const img = els.find((e) => e.tagName === "img");
    expect(img?.properties["src"]).toBe(`wikilink:${encodeURIComponent("그림.png")}`);
  });

  it("코드 안의 [[...]]는 링크가 아니다", () => {
    const els = elements(markdownToHast("`[[x]]`\n\n```\n[[y]]\n```"));
    expect(els.some((e) => e.tagName === "a")).toBe(false);
  });

  it("원문 HTML과 스크립트를 렌더링하지 않는다", () => {
    const els = elements(
      markdownToHast(
        '<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\n<iframe src="/"></iframe>',
      ),
    );
    expect(els.map((e) => e.tagName)).not.toContain("script");
    expect(els.map((e) => e.tagName)).not.toContain("iframe");
    expect(els.some((e) => e.tagName === "img")).toBe(false);
  });

  it("javascript: 링크는 href를 지운다", () => {
    const els = elements(markdownToHast("[x](javascript:alert(1)) [y](data:text/html,hi)"));
    for (const a of els.filter((e) => e.tagName === "a")) {
      expect(JSON.stringify(a.properties["href"] ?? "")).not.toMatch(/^"(javascript|data):/);
    }
  });

  it("프론트매터는 본문에 나오지 않고 GFM 표/체크박스는 나온다", () => {
    const els = elements(markdownToHast("---\ntitle: x\n---\n| a |\n|---|\n| b |\n\n- [x] done"));
    expect(els.map((e) => e.tagName)).toContain("table");
    expect(els.some((e) => e.tagName === "input")).toBe(true);
    expect(JSON.stringify(els)).not.toContain("title: x");
  });
});
