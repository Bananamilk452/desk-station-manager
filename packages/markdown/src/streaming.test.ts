import { describe, expect, it } from "vitest";
import { completeStreamingMarkdown as fix } from "./streaming.ts";

describe("completeStreamingMarkdown", () => {
  it("완성된 글은 그대로 둔다", () => {
    const md = "# 제목\n\n**굵게** _기울임_ `코드` [링크](https://a.b)\n\n- 하나\n- 둘";
    expect(fix(md)).toBe(md);
  });

  it("열린 코드 블록을 닫는다", () => {
    expect(fix("설명\n\n```ts\nconst a = 1")).toBe("설명\n\n```ts\nconst a = 1\n```");
    expect(fix("~~~~\nx\n")).toBe("~~~~\nx\n~~~~");
    // 코드 블록 안의 기호는 건드리지 않는다
    expect(fix("```\n**a [b\n")).toBe("```\n**a [b\n```");
  });

  it("닫힌 코드 블록 뒤의 문단만 보정한다", () => {
    expect(fix("```\n**\n```\n**굵")).toBe("```\n**\n```\n**굵**");
  });

  it("덜 쓴 펜스와 목록/제목 기호를 감춘다", () => {
    expect(fix("문단\n``")).toBe("문단");
    expect(fix("항목:\n-")).toBe("항목:");
    expect(fix("항목:\n- ")).toBe("항목:");
    expect(fix("글\n##")).toBe("글");
    expect(fix("글\n2.")).toBe("글");
  });

  it("강조와 취소선을 열린 순서의 반대로 닫는다", () => {
    expect(fix("**굵게")).toBe("**굵게**");
    expect(fix("**굵게 *기울임")).toBe("**굵게 *기울임***");
    expect(fix("~~취소")).toBe("~~취소~~");
    expect(fix("__굵게")).toBe("__굵게__");
    expect(fix("***둘 다")).toBe("***둘 다***");
  });

  it("닫는 기호 앞의 공백을 지운다", () => {
    expect(fix("**굵게 ")).toBe("**굵게**");
  });

  it("내용 없는 여는 기호는 지운다", () => {
    expect(fix("문장 **")).toBe("문장");
    expect(fix("문장 `")).toBe("문장");
  });

  it("목록 기호, 곱셈, snake_case는 강조로 보지 않는다", () => {
    expect(fix("* 하나\n* 둘")).toBe("* 하나\n* 둘");
    expect(fix("2 * 3 = 6")).toBe("2 * 3 = 6");
    expect(fix("my__var 값")).toBe("my__var 값");
  });

  it("열린 인라인 코드를 닫고 그 안의 기호는 무시한다", () => {
    expect(fix("`a **b")).toBe("`a **b`");
    expect(fix("``a ` b")).toBe("``a ` b``");
    expect(fix("`x` **y")).toBe("`x` **y**");
  });

  it("빈 줄 앞 문단의 강조는 건드리지 않는다", () => {
    expect(fix("**a\n\n*b")).toBe("**a\n\n*b*");
  });

  it("덜 쓴 링크와 이미지", () => {
    expect(fix("보기 [문서](https://exa")).toBe("보기 [문서](#)");
    expect(fix("보기 [문서")).toBe("보기 문서");
    expect(fix("[[노트")).toBe("노트");
    expect(fix("그림 ![alt](/a.p")).toBe("그림");
    expect(fix("그림 ![al")).toBe("그림");
  });

  it("머리글/구분선이 아직 없는 표는 감춘다", () => {
    expect(fix("표:\n| a | b")).toBe("표:");
    expect(fix("표:\n| a | b |\n|---")).toBe("표:");
    expect(fix("| a | b |\n|---|---|")).toBe("| a | b |\n|---|---|");
    expect(fix("| a | b |\n|---|---|\n| 1 | 2")).toBe("| a | b |\n|---|---|\n| 1 | 2");
  });

  it("이스케이프한 기호는 세지 않는다", () => {
    expect(fix("\\*별 하나")).toBe("\\*별 하나");
  });
});
