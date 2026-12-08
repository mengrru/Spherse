import { describe, expect, it } from "vitest";
import {
  buildFileSrcDoc,
  buildInlineSrcDoc,
  injectBase,
  injectRuntimeScript,
} from "./html-sandbox";

describe("html-sandbox", () => {
  it("injects runtime script safely before SDK and escapes script breakouts and $-patterns", () => {
    const html = "<html><head><title>Card</title></head><body>hi</body></html>";
    const result = buildFileSrcDoc(
      html,
      "http://127.0.0.1:53972/api/projects/p1/preview/__ticket/t1/cards/card.html",
      { sessionId: 's1</script>$&$$', agentId: "a1", projectId: "p1" },
    );

    expect(result).toContain("data-spherse-runtime");
    expect(result).toContain('\\u003c/script\\u003e$\\u0026$$');
    expect(result).not.toContain('s1</script>');
    expect(result.indexOf("<base href=")).toBeLessThan(result.indexOf("data-spherse-runtime"));
    expect(result.indexOf("data-spherse-runtime")).toBeLessThan(result.indexOf("data-spherse-sdk"));
  });

  it("escapes attribute characters in injectBase and ignores empty baseUrl", () => {
    expect(injectBase("<html><head></head></html>", "")).toBe("<html><head></head></html>");
    const out = injectBase("<html><head></head></html>", 'http://x/a"b&c<d>');
    expect(out).toContain('<base href="http://x/a&quot;b&amp;c&lt;d&gt;">');
  });

  it("preserves $-patterns in runtime injection and inline srcDoc", () => {
    const out = injectRuntimeScript("<html><head></head></html>", { sessionId: "$' $1 $$" });
    expect(out).toContain(`"$' $1 $$"`);
    const inline = buildInlineSrcDoc("<div>hello</div>", "http://127.0.0.1/api/projects/p1/preview/__ticket/t1/", {
      sessionId: "s1",
    });
    expect(inline).toContain("data-spherse-runtime");
    expect(inline).toContain("data-spherse-sdk");
  });
});
