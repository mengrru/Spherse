import { describe, expect, it, vi } from "vitest";
import { formatPreviewEtag, PREVIEW_MAX_HTML_BYTES } from "@spherse/sdk/preview";
import { servePreviewResource, type PreviewFileReader } from "../sandbox/opfs-preview.js";

function createMemoryReader(files: Record<string, string>): PreviewFileReader {
  const encoder = new TextEncoder();
  return async (canonicalPath, select) => {
    if (!(canonicalPath in files)) return null;
    const bytes = encoder.encode(files[canonicalPath]);
    const meta = { size: bytes.byteLength, mtime: 1_700_000_000_000 };
    const mode = select(meta);
    if (mode === "skip") {
      return { ...meta, data: null };
    }
    const slice = mode ? bytes.subarray(mode.start, mode.end + 1) : bytes;
    const copy = new Uint8Array(slice.byteLength);
    copy.set(slice);
    return { ...meta, data: copy.buffer };
  };
}

describe("servePreviewResource", () => {
  it("rejects oversized HTML files with 413 without reading their body even when If-None-Match matches", async () => {
    const readData = vi.fn();
    const res = await servePreviewResource(
      "/projects/demo",
      "huge.html",
      async (_rel, select) => {
        const meta = { size: PREVIEW_MAX_HTML_BYTES + 1, mtime: 123 };
        const mode = select(meta);
        if (mode === "skip") {
          return { ...meta, data: null };
        }
        readData();
        return { ...meta, data: new ArrayBuffer(0) };
      },
      { ifNoneMatch: formatPreviewEtag(PREVIEW_MAX_HTML_BYTES + 1, 123) },
    );
    expect(res.status).toBe(413);
    expect(res.headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(readData).not.toHaveBeenCalled();
  });

  it("resets per-attempt range/status flags when reader retries select after file changes", async () => {
    const res = await servePreviewResource(
      "/projects/demo",
      "clip.mp4",
      async (_rel, select) => {
        const firstRange = select({ size: 1000, mtime: 1 });
        expect(firstRange).toEqual({ start: 500, end: 599 });
        const secondRange = select({ size: 10, mtime: 2 });
        expect(secondRange).toBeNull();
        return { size: 10, mtime: 2, data: new Uint8Array(10).buffer };
      },
      { range: "bytes=500-599" },
    );
    expect(res.status).toBe(200);
    expect(res.headers["Content-Range"]).toBeUndefined();
    expect(res.body.byteLength).toBe(10);
  });

  it("enforces access policy, extension checks, percent filenames, ticket stripping, and SVG CSP", async () => {
    const reader = createMemoryReader({
      "reports/100%done.html": "<html><head></head><body>ok</body></html>",
      "icons/logo.svg": "<svg></svg>",
      html: "not-an-html-extension",
      ".spherse/secret.json": '{"secret":true}',
    });

    const rawRes = await servePreviewResource("/projects/demo", "reports/100%done.html", reader);
    expect(rawRes.status).toBe(200);
    expect(new TextDecoder().decode(rawRes.body)).toContain("data-spherse-sdk");

    const encodedRes = await servePreviewResource("/projects/demo", "reports/100%25done.html", reader, {
      urlEncoded: true,
    });
    expect(encodedRes.status).toBe(200);

    const ticketRes = await servePreviewResource(
      "/projects/demo",
      "__ticket/tkt123/reports/100%25done.html",
      reader,
      { urlEncoded: true },
    );
    expect(ticketRes.status).toBe(200);

    const svgRes = await servePreviewResource("/projects/demo", "icons/logo.svg", reader);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers["Content-Security-Policy"]).toBe("sandbox");

    const dotlessRes = await servePreviewResource("/projects/demo", "html", reader);
    expect(dotlessRes.status).toBe(403);

    const blockedRes = await servePreviewResource("/projects/demo", ".spherse/secret.json", reader);
    expect(blockedRes.status).toBe(403);

    const smuggledSlashRes = await servePreviewResource(
      "/projects/demo",
      "reports%2F100%25done.html",
      reader,
      { urlEncoded: true },
    );
    expect(smuggledSlashRes.status).toBe(403);
  });
});
