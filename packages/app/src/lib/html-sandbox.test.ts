import { describe, expect, it, vi } from "vitest";
import { SDK_FILENAME } from "@spherse/sdk";
import {
  buildFileSrcDoc,
  buildInlineSrcDoc,
  buildOpaqueFallbackSrcDoc,
  injectBase,
  injectRuntimeScript,
} from "./html-sandbox";
import type { PreviewSandboxHostApi } from "./host-bridge";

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

  it("rewrites safe assets to blob URLs, inlines SVG as data URL, and blocks HTML blobs in opaque fallback", async () => {
    const createdBlobs: Blob[] = [];
    const origCreate = URL.createObjectURL;
    let counter = 0;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      createdBlobs.push(blob);
      counter += 1;
      return `blob:https://host.test/${counter}`;
    });

    try {
      const resources: Record<string, { contentType: string; text: string }> = {
        "cards/pic.png": { contentType: "image/png", text: "PNG" },
        "cards/icon.svg": { contentType: "image/svg+xml", text: "<svg><script>alert(1)</script></svg>" },
        "cards/evil.html": { contentType: "text/html", text: "<script>alert(1)</script>" },
        "cards/style.css": { contentType: "text/css", text: "body{color:red}" },
        "cards/app.js": { contentType: "application/javascript", text: "console.log(1)" },
      };
      const sandbox: PreviewSandboxHostApi = {
        sandboxOrigin: null,
        getActiveSandboxOrigin: () => null,
        ensureReady: async () => false,
        getFileFrameUrl: () => null,
        registerCard: () => null,
        readPreviewResource: async (_pid, relPath) => {
          const item = resources[relPath];
          if (!item) return { status: 404, contentType: "text/plain", body: new ArrayBuffer(0) };
          const bytes = new TextEncoder().encode(item.text);
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          return { status: 200, contentType: item.contentType, body: copy.buffer };
        },
      };

      const html = [
        "<html><head>",
        '<link rel="stylesheet" href="./style.css">',
        '<link rel="stylesheet" href="./evil.html">',
        `<script src="./${SDK_FILENAME}"></script>`,
        '<script src="./app.js"></script>',
        "</head><body>",
        '<img id="png" src="./pic.png">',
        '<img id="svg" src="./icon.svg">',
        '<img id="html" src="./evil.html">',
        "</body></html>",
      ].join("");

      const built = await buildOpaqueFallbackSrcDoc({
        html,
        projectId: "p1",
        baseDir: "cards/",
        sandbox,
        runtime: { sessionId: "s1", projectId: "p1" },
      });

      expect(built.blobUrls).toHaveLength(3);
      expect(createdBlobs.map((b) => b.type).sort()).toEqual([
        "application/javascript",
        "image/png",
        "text/css",
      ]);
      expect(built.srcDoc).toContain("data:image/svg+xml;base64,");
      expect(built.srcDoc).toContain('id="html" src="./evil.html"');
      expect(built.srcDoc).not.toContain(SDK_FILENAME);
      expect(built.srcDoc).toContain("data-spherse-fetch-proxy");
      expect(built.srcDoc).toContain("data-spherse-runtime");
    } finally {
      URL.createObjectURL = origCreate;
    }
  });
});
