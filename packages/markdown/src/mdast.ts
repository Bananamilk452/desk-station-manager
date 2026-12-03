import type { Root } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

// 마크다운 → mdast (서버용, 렌더링 없음). 문서 생성(create_document, notes 내보내기, ADR 029/033)이 쓴다.

const processor = unified().use(remarkParse).use(remarkFrontmatter, ["yaml"]).use(remarkGfm);

export function parseMarkdownAst(source: string): Root {
  // remark-parse가 만든 트리는 mdast Root다 (위 플러그인들은 트리 형식을 바꾸지 않는다)
  return processor.parse(source);
}

export type { Root } from "mdast";
