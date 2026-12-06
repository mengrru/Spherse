import { describe, expect, it } from "vitest";
import {
  computeBatchDelay,
  rehypeStreamFade,
  segmentLines,
  segmentProse,
  STREAM_FADE_CLASS,
} from "./rehype-stream-fade";

describe("segmentProse", () => {
  it("preserves exact source text across English, CJK, and mixed input", () => {
    const inputs = [
      "Hello, world! This is a test.",
      "你好，世界！这是一段流式渐出测试。",
      "Mix 中文 and English 123\nsecond line",
    ];
    for (const input of inputs) {
      const segments = segmentProse(input);
      expect(segments.map((s) => s.text).join("")).toBe(input);
      expect(segments.length).toBeGreaterThan(1);
    }
  });

  it("merges trailing horizontal spaces onto the preceding segment", () => {
    const segments = segmentProse("Hello world");
    expect(segments).toEqual([
      { text: "Hello ", offset: 0 },
      { text: "world", offset: 6 },
    ]);
  });
});

describe("segmentLines", () => {
  it("splits code by line while preserving trailing newlines and offsets", () => {
    const segments = segmentLines("const a = 1;\nconst b = 2;\nlast");
    expect(segments).toEqual([
      { text: "const a = 1;\n", offset: 0 },
      { text: "const b = 2;\n", offset: 13 },
      { text: "last", offset: 26 },
    ]);
  });
});

describe("computeBatchDelay", () => {
  it("returns 0ms for small chunks and caps micro-stagger at 120ms", () => {
    expect(computeBatchDelay(0, [0])).toBe(0);
    expect(computeBatchDelay(5, [0])).toBe(0);
    expect(computeBatchDelay(6, [0])).toBe(20);
    expect(computeBatchDelay(18, [0])).toBe(60);
    expect(computeBatchDelay(100, [0])).toBe(120);
  });

  it("keeps delays stable for earlier batches as new batches arrive", () => {
    const firstFrame = computeBatchDelay(12, [0]);
    const laterFrame = computeBatchDelay(12, [0, 20, 45]);
    expect(laterFrame).toBe(firstFrame);
    expect(computeBatchDelay(22, [0, 20, 45])).toBe(0);
    expect(computeBatchDelay(32, [0, 20, 45])).toBe(40);
  });
});

describe("rehypeStreamFade", () => {
  it("wraps phrasing text in fade spans, skips text before skipBeforeOffset, and leaves structural whitespace untouched", () => {
    const tree = {
      type: "root" as const,
      children: [
        {
          type: "element" as const,
          tagName: "table",
          children: [
            { type: "text" as const, value: "\n" },
            {
              type: "element" as const,
              tagName: "tr",
              children: [
                { type: "text" as const, value: "\n" },
                {
                  type: "element" as const,
                  tagName: "td",
                  children: [
                    {
                      type: "text" as const,
                      value: "old new",
                      position: { start: { offset: 0 } },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    rehypeStreamFade({ skipBeforeOffset: 4, cutOffsets: [4] })(tree);

    const table = tree.children[0] as { children: Array<{ type: string; value?: string; tagName?: string; children?: unknown[] }> };
    expect(table.children[0]).toEqual({ type: "text", value: "\n" });
    const tr = table.children[1] as { children: Array<{ type: string; value?: string; children?: unknown[] }> };
    expect(tr.children[0]).toEqual({ type: "text", value: "\n" });
    const td = tr.children[1] as { children: Array<{ type: string; value?: string; tagName?: string; properties?: Record<string, unknown> }> };
    expect(td.children[0]).toEqual({ type: "text", value: "old " });
    expect(td.children[1].tagName).toBe("span");
    expect(td.children[1].properties?.className).toEqual([STREAM_FADE_CLASS]);
  });

  it("segments pre > code by line instead of by word", () => {
    const tree = {
      type: "root" as const,
      children: [
        {
          type: "element" as const,
          tagName: "pre",
          children: [
            {
              type: "element" as const,
              tagName: "code",
              children: [
                {
                  type: "text" as const,
                  value: "const x = 1;\nconst y = 2;",
                  position: { start: { offset: 4 } },
                },
              ],
            },
          ],
        },
      ],
    };

    rehypeStreamFade({ skipBeforeOffset: 0, cutOffsets: [0] })(tree);

    const pre = tree.children[0] as { children: Array<{ children: Array<{ tagName?: string; children?: Array<{ value: string }> }> }> };
    const codeChildren = pre.children[0].children;
    expect(codeChildren).toHaveLength(2);
    expect(codeChildren[0].children?.[0].value).toBe("const x = 1;\n");
    expect(codeChildren[1].children?.[0].value).toBe("const y = 2;");
  });
});
