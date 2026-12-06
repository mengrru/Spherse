import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { STREAM_FADE_CLASS } from "./rehype-stream-fade";
import { StreamingMarkdown } from "./StreamingMarkdown";

describe("StreamingMarkdown", () => {
  it("wraps streamed prose segments in fade spans with reduced-motion support", () => {
    const { container } = render(<StreamingMarkdown>你好世界，这是渐出效果。</StreamingMarkdown>);
    const spans = container.querySelectorAll("span");
    expect(spans.length).toBeGreaterThan(1);
    for (const span of spans) {
      expect(span.className).toContain(STREAM_FADE_CLASS);
      expect(span.className).toContain("motion-reduce:animate-none");
    }
    expect(container.textContent).toBe("你好世界，这是渐出效果。");
  });

  it("keeps a flat DOM container so paragraph last:mb-0 applies only to the final paragraph", () => {
    const { container } = render(
      <StreamingMarkdown>{"First paragraph\n\nSecond paragraph"}</StreamingMarkdown>,
    );
    const wrapper = container.firstElementChild!;
    const paragraphs = Array.from(wrapper.children).filter((el) => el.tagName === "P");
    expect(paragraphs).toHaveLength(2);
  });

  it("skips initial fade on mid-stream mount (>200 chars) but fades newly arrived blocks", () => {
    const initial = "a".repeat(220);
    const { container, rerender } = render(<StreamingMarkdown>{initial}</StreamingMarkdown>);
    expect(container.querySelectorAll("span")).toHaveLength(0);

    rerender(<StreamingMarkdown>{`${initial}\n\nNew trailing paragraph`}</StreamingMarkdown>);
    const spans = container.querySelectorAll("span");
    expect(spans.length).toBeGreaterThan(0);
    expect(Array.from(spans).map((s) => s.textContent).join("")).toBe("New trailing paragraph");
  });

  it("renders fenced code blocks with line-level fade spans", () => {
    const md = "```ts\nconst a = 1;\nconst b = 2;\n```";
    const { container } = render(<StreamingMarkdown>{md}</StreamingMarkdown>);
    const code = container.querySelector("pre[data-md-code] code")!;
    const spans = code.querySelectorAll("span");
    expect(spans).toHaveLength(2);
    expect(spans[0].textContent).toBe("const a = 1;\n");
    expect(spans[1].textContent).toBe("const b = 2;\n");
  });
});
