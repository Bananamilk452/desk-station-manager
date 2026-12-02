import { describe, expect, it } from "vitest";
import {
  extractTags,
  extractWikilinks,
  newNotePathFor,
  noteTitle,
  resolveWikilink,
  splitFrontmatter,
} from "./parse.ts";

describe("splitFrontmatter (T2.27)", () => {
  it("YAML 블록과 본문을 나눈다", () => {
    const fm = splitFrontmatter("---\ntitle: 회의록\ntags: [업무, 회의]\n---\n# 본문\n");
    expect(fm.data).toEqual({ title: "회의록", tags: ["업무", "회의"] });
    expect(fm.body).toBe("# 본문\n");
    expect(fm.raw.startsWith("---\n")).toBe(true);
  });

  it("블록이 없으면 data=null, 본문 전체", () => {
    expect(splitFrontmatter("# hi")).toEqual({ data: null, raw: "", body: "# hi", error: null });
  });

  it("빈 블록, CRLF, BOM", () => {
    expect(splitFrontmatter("---\n---\nx").data).toEqual({});
    expect(splitFrontmatter("\uFEFF---\r\na: 1\r\n---\r\nbody").data).toEqual({ a: 1 });
  });

  it("YAML 오류와 키-값이 아닌 값은 error로 알린다", () => {
    expect(splitFrontmatter("---\na: [1,\n---\n").error).not.toBeNull();
    expect(splitFrontmatter("---\n- a\n- b\n---\n").error).toMatch(/키-값/);
  });

  it("별칭 폭탄을 거부한다", () => {
    const bomb = [
      "---",
      "a: &a [x,x,x,x,x,x,x,x,x]",
      ...Array.from({ length: 8 }, (_, i) => {
        const prev = String.fromCharCode(97 + i);
        const cur = String.fromCharCode(98 + i);
        return `${cur}: &${cur} [*${prev},*${prev},*${prev},*${prev},*${prev},*${prev},*${prev},*${prev},*${prev}]`;
      }),
      "---",
      "",
    ].join("\n");
    expect(splitFrontmatter(bomb).error).not.toBeNull();
  });
});

describe("extractWikilinks (T2.26)", () => {
  it("대상/제목/별칭/임베드를 읽고 코드 안은 무시한다", () => {
    const body = [
      "[[노트]] 와 [[폴더/다른 노트|별칭]] 그리고 [[노트#제목]]",
      "![[그림.png]]",
      "`[[인라인 코드]]`",
      "```",
      "[[코드 블록]]",
      "```",
      "[[]] [[|x]]",
    ].join("\n");
    expect(extractWikilinks(body).map((l) => [l.target, l.heading, l.alias, l.embed])).toEqual([
      ["노트", null, null, false],
      ["폴더/다른 노트", null, "별칭", false],
      ["노트", "제목", null, false],
      ["그림.png", null, null, true],
    ]);
  });
});

describe("extractTags (T2.32)", () => {
  it("본문 #태그와 프론트매터 tags를 합친다", () => {
    const tags = extractTags("본문 #할일 #업무/프로젝트 #123 a#b `#코드`\n#영어Tag", {
      tags: ["회의", "#업무/프로젝트"],
    });
    expect(tags).toEqual(
      ["업무/프로젝트", "영어Tag", "할일", "회의"].toSorted((a, b) => a.localeCompare(b, "ko")),
    );
    expect(extractTags("", { tags: "a, b" })).toEqual(["a", "b"]);
  });

  it("제목(# 제목)은 태그가 아니다", () => {
    expect(extractTags("# 제목\n## 소제목", null)).toEqual([]);
  });
});

describe("resolveWikilink", () => {
  const files = [
    "Inbox.md",
    "work/회의록.md",
    "work/2026/회의록.md",
    "personal/일기.md",
    "attachments/그림.png",
  ];
  it("경로/이름/가까운 파일 순서로 찾는다", () => {
    expect(resolveWikilink("Inbox", files)).toBe("Inbox.md");
    expect(resolveWikilink("inbox", files)).toBe("Inbox.md");
    expect(resolveWikilink("일기", files)).toBe("personal/일기.md");
    expect(resolveWikilink("work/2026/회의록", files)).toBe("work/2026/회의록.md");
    expect(resolveWikilink("회의록", files, "work/2026/a.md")).toBe("work/2026/회의록.md");
    expect(resolveWikilink("회의록", files, "work/b.md")).toBe("work/회의록.md");
    expect(resolveWikilink("그림.png", files)).toBe("attachments/그림.png");
    expect(resolveWikilink("없음", files)).toBeNull();
  });

  it("새 노트 경로", () => {
    expect(newNotePathFor("새 노트")).toBe("새 노트.md");
    expect(newNotePathFor("a:b?")).toBe("a-b-.md");
  });
});

describe("noteTitle", () => {
  it("title → # 제목 → 파일 이름", () => {
    expect(noteTitle("a/b.md", splitFrontmatter("---\ntitle: T\n---\n# H"))).toBe("T");
    expect(noteTitle("a/b.md", splitFrontmatter("# 제목입니다\n본문"))).toBe("제목입니다");
    expect(noteTitle("a/b.md", splitFrontmatter("본문"))).toBe("b");
  });
});
