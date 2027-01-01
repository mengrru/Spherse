import { describe, expect, it } from "vitest";
import {
  buildPreviewAssetHeaders,
  buildPreviewHtmlHeaders,
  buildPreviewNotModifiedHeaders,
  buildPreviewSdkHeaders,
  decodePreviewRelPath,
  formatPreviewEtag,
  hasEncodedPathSeparator,
  injectPreviewSdk,
  isPreviewHtmlExtension,
  isPreviewNotModified,
  isPreviewSdkRequest,
  parseByteRange,
  PREVIEW_CONTENT_TYPES,
  PREVIEW_MAX_HTML_BYTES,
  resolvePreviewExtension,
} from "../preview.js";

describe("@spherse/sdk/preview", () => {
  it("exposes all 31 allowed preview MIME types and 10 MiB HTML cap", () => {
    expect(Object.keys(PREVIEW_CONTENT_TYPES)).toHaveLength(31);
    expect(PREVIEW_CONTENT_TYPES.html).toBe("text/html");
    expect(PREVIEW_CONTENT_TYPES.svg).toBe("image/svg+xml");
    expect(PREVIEW_CONTENT_TYPES.mp4).toBe("video/mp4");
    expect(PREVIEW_CONTENT_TYPES.mkv).toBe("video/x-matroska");
    expect(PREVIEW_MAX_HTML_BYTES).toBe(10 * 1024 * 1024);
  });

  it("resolves extensions safely and rejects dotless, leading-dot, prototype, and disallowed names", () => {
    expect(resolvePreviewExtension("cards/demo.HTML")).toBe("html");
    expect(resolvePreviewExtension("dir\\nested\\pic.PNG")).toBe("png");
    expect(resolvePreviewExtension(".hidden.html")).toBe("html");
    expect(resolvePreviewExtension("html")).toBeNull();
    expect(resolvePreviewExtension(".html")).toBeNull();
    expect(resolvePreviewExtension("foo.")).toBeNull();
    expect(resolvePreviewExtension("dir.html/")).toBeNull();
    expect(resolvePreviewExtension("notes.txt")).toBeNull();
    expect(resolvePreviewExtension("evil.constructor")).toBeNull();
    expect(resolvePreviewExtension("evil.__proto__")).toBeNull();
    expect(resolvePreviewExtension("evil.toString")).toBeNull();
    expect(isPreviewHtmlExtension("html")).toBe(true);
    expect(isPreviewHtmlExtension("htm")).toBe(true);
    expect(isPreviewHtmlExtension("svg")).toBe(false);
  });

  it("identifies reserved SDK requests across POSIX and backslash paths", () => {
    expect(isPreviewSdkRequest("__spherse-sdk.js")).toBe(true);
    expect(isPreviewSdkRequest("sub/dir/__spherse-sdk.js")).toBe(true);
    expect(isPreviewSdkRequest("sub\\__spherse-sdk.js")).toBe(true);
    expect(isPreviewSdkRequest("__spherse-sdk.js/")).toBe(false);
    expect(isPreviewSdkRequest("other.js")).toBe(false);
  });

  it("injects the SDK script tag idempotently", () => {
    const injected = injectPreviewSdk("<html><head><title>t</title></head><body>ok</body></html>");
    expect(injected).toContain('<script src="__spherse-sdk.js" data-spherse-sdk></script>');
    expect(injectPreviewSdk(injected)).toBe(injected);
  });

  it("parses byte ranges and rejects malformed, out-of-bounds, and invalid-size inputs", () => {
    expect(parseByteRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseByteRange("bytes=0-999", 100)).toEqual({ start: 0, end: 99 });
    expect(parseByteRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=-500", 100)).toEqual({ start: 0, end: 99 });
    expect(parseByteRange("bytes=-0", 100)).toBeNull();
    expect(parseByteRange("bytes=10-5", 100)).toBeNull();
    expect(parseByteRange("bytes=100-100", 100)).toBeNull();
    expect(parseByteRange("bytes=200-300", 100)).toBeNull();
    expect(parseByteRange("bytes=-", 100)).toBeNull();
    expect(parseByteRange("bytes=0-1", 0)).toBeNull();
    expect(parseByteRange("bytes=0-1", -10)).toBeNull();
    expect(parseByteRange("bytes=0-1", Number.NaN)).toBeNull();
    expect(parseByteRange("bytes=0-1,2-3", 100)).toBeNull();
  });

  it("formats ETags and checks If-None-Match across string and array forms", () => {
    const etag = formatPreviewEtag(128, 1700000000);
    expect(etag).toBe('"128-1700000000"');
    expect(isPreviewNotModified(etag, etag)).toBe(true);
    expect(isPreviewNotModified(["other", etag], etag)).toBe(true);
    expect(isPreviewNotModified('"other"', etag)).toBe(false);
    expect(isPreviewNotModified(undefined, etag)).toBe(false);
    expect(isPreviewNotModified(null, etag)).toBe(false);
  });

  it("decodes preview relative paths, strips single __ticket prefix only, and detects encoded separators", () => {
    expect(decodePreviewRelPath("cards/demo.html")).toBe("cards/demo.html");
    expect(decodePreviewRelPath("reports/100%完成.html", false)).toBe("reports/100%完成.html");
    expect(decodePreviewRelPath("reports/a%20b.png", false)).toBe("reports/a%20b.png");
    expect(decodePreviewRelPath("reports/100%25%E5%AE%8C%E6%88%90.html", true)).toBe("reports/100%完成.html");
    expect(decodePreviewRelPath("__ticket/tkt123/cards/demo.html", true)).toBe("cards/demo.html");
    expect(decodePreviewRelPath("__ticket/tkt123/__ticket/nested/a.html", true)).toBeNull();
    expect(decodePreviewRelPath("__auth/tok123/cards/demo.html", true)).toBe("__auth/tok123/cards/demo.html");
    expect(decodePreviewRelPath("%E0%A4%A", true)).toBeNull();

    expect(hasEncodedPathSeparator("cards/demo.html")).toBe(false);
    expect(hasEncodedPathSeparator("cards%2Fdemo.html")).toBe(true);
    expect(hasEncodedPathSeparator("cards%5Cdemo.html")).toBe(true);
    expect(hasEncodedPathSeparator("%E0%A4%A/cards%2Fdemo.html")).toBe(true);
  });

  it("builds canonical response headers for SDK, 304, HTML, SVG, and 206 byte ranges", () => {
    const etag = formatPreviewEtag(1000, 123);
    expect(buildPreviewSdkHeaders()).toEqual({
      "Content-Type": "application/javascript",
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
    });
    expect(buildPreviewNotModifiedHeaders(etag)).toEqual({
      "Cache-Control": "no-cache",
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
    });
    expect(buildPreviewHtmlHeaders("html", etag)).toEqual({
      "Content-Type": "text/html",
      "Cache-Control": "no-cache",
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
    });
    expect(buildPreviewHtmlHeaders("html", etag, { sandboxCsp: true })).toEqual({
      "Content-Type": "text/html",
      "Cache-Control": "no-cache",
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox allow-scripts allow-forms",
    });
    expect(buildPreviewAssetHeaders("svg", etag)).toEqual({
      "Content-Type": "image/svg+xml",
      "Cache-Control": "no-cache",
      ETag: etag,
      "Accept-Ranges": "bytes",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
    });
    expect(buildPreviewAssetHeaders("mp4", etag, { start: 0, end: 99, totalSize: 1000 })).toEqual({
      "Content-Type": "video/mp4",
      "Cache-Control": "no-cache",
      ETag: etag,
      "Accept-Ranges": "bytes",
      "X-Content-Type-Options": "nosniff",
      "Content-Range": "bytes 0-99/1000",
      "Content-Length": "100",
    });
    expect(buildPreviewAssetHeaders("webm", etag, undefined, 2048)).toEqual({
      "Content-Type": "video/webm",
      "Cache-Control": "no-cache",
      ETag: etag,
      "Accept-Ranges": "bytes",
      "X-Content-Type-Options": "nosniff",
      "Content-Length": "2048",
    });
    expect(buildPreviewAssetHeaders("webm", etag, undefined, 0)["Content-Length"]).toBe("0");
    expect(buildPreviewAssetHeaders("webm", etag, undefined, -1)["Content-Length"]).toBeUndefined();
    expect(
      buildPreviewAssetHeaders("webm", etag, { start: 0, end: 9, totalSize: 100 }, 100)["Content-Length"],
    ).toBe("10");
  });
});
