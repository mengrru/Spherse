import { describe, expect, it } from "vitest";
import { splitMarkdownBlocks } from "./split-markdown-blocks";

describe("splitMarkdownBlocks", () => {
  it("returns an empty array for empty or whitespace-only input", () => {
    expect(splitMarkdownBlocks("")).toEqual([]);
    expect(splitMarkdownBlocks("   \n\n\t  ")).toEqual([]);
  });

  it("splits paragraphs separated by blank lines", () => {
    expect(splitMarkdownBlocks("first paragraph\n\nsecond paragraph\n\nthird")).toEqual([
      "first paragraph",
      "second paragraph",
      "third",
    ]);
  });

  it("never splits inside fenced code blocks containing blank lines", () => {
    const md = "```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nafter code";
    expect(splitMarkdownBlocks(md)).toEqual([
      "```ts\nconst a = 1;\n\nconst b = 2;\n```",
      "after code",
    ]);
  });

  it("handles tilde fences and CRLF line endings", () => {
    const md = "~~~js\r\nline1\r\n\r\nline2\r\n~~~\r\n\r\nafter";
    expect(splitMarkdownBlocks(md)).toEqual([
      "~~~js\nline1\n\nline2\n~~~",
      "after",
    ]);
  });

  it("does not treat inline triple backticks as an opening fence", () => {
    const md = "```code``` inline text\n\nnext paragraph";
    expect(splitMarkdownBlocks(md)).toEqual([
      "```code``` inline text",
      "next paragraph",
    ]);
  });

  it("separates a leading paragraph from a following list while keeping loose list items together", () => {
    const md = "Here are the steps:\n\n1. First\n\n2. Second\n\nDone.";
    expect(splitMarkdownBlocks(md)).toEqual([
      "Here are the steps:",
      "1. First\n\n2. Second",
      "Done.",
    ]);
  });

  it("keeps indented fenced code blocks inside a loose list intact", () => {
    const md = "- step one\n\n  ```ts\n  a()\n\n  b()\n  ```\n\n- step two";
    expect(splitMarkdownBlocks(md)).toEqual([md]);
  });

  it("avoids prematurely splitting an incomplete trailing ordered list prefix during streaming", () => {
    expect(splitMarkdownBlocks("1. first\n\n2")).toEqual(["1. first\n\n2"]);
    expect(splitMarkdownBlocks("1. first\n\n2.")).toEqual(["1. first\n\n2."]);
    expect(splitMarkdownBlocks("1. first\n\n2. second")).toEqual(["1. first\n\n2. second"]);
  });

  it("does not prematurely close a top-level fence on a 4-space indented fence line", () => {
    const md = "```md\n    ```\n\nstill inside\n```\n\nafter";
    expect(splitMarkdownBlocks(md)).toEqual([
      "```md\n    ```\n\nstill inside\n```",
      "after",
    ]);
  });

  it("keeps multi-paragraph blockquotes together including 0-3 space indentation", () => {
    const md = " > quote one\n\n > quote two\n\noutside";
    expect(splitMarkdownBlocks(md)).toEqual([
      " > quote one\n\n > quote two",
      "outside",
    ]);
  });
});
