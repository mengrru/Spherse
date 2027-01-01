import { describe, expect, it, vi } from "vitest";
import { formatPreviewEtag, PREVIEW_MAX_HTML_BYTES } from "@spherse/sdk/preview";
import {
  OPFS_PREVIEW_MAX_RANGE_BYTES,
  servePreviewResource,
  type PreviewFileReader,
} from "../sandbox/opfs-preview.js";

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

  it("caps open-ended and oversized byte ranges to maxRangeBytes and attaches Content-Length on 200", async () => {
    expect(OPFS_PREVIEW_MAX_RANGE_BYTES).toBe(4 * 1024 * 1024);
    const bytes = new Uint8Array(25);
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = i;
    const reader: PreviewFileReader = async (_rel, select) => {
      const meta = { size: bytes.byteLength, mtime: 42 };
      const mode = select(meta);
      if (mode === "skip") return { ...meta, data: null };
      const slice = mode ? bytes.subarray(mode.start, mode.end + 1) : bytes;
      const copy = new Uint8Array(slice.byteLength);
      copy.set(slice);
      return { ...meta, data: copy.buffer };
    };

    const fullRes = await servePreviewResource("/projects/demo", "movie.webm", reader);
    expect(fullRes.status).toBe(200);
    expect(fullRes.contentType).toBe("video/webm");
    expect(fullRes.headers["Content-Length"]).toBe("25");
    expect(fullRes.headers["Accept-Ranges"]).toBe("bytes");

    const firstChunk = await servePreviewResource("/projects/demo", "movie.webm", reader, {
      range: "bytes=0-",
      maxRangeBytes: 10,
    });
    expect(firstChunk.status).toBe(206);
    expect(firstChunk.headers["Content-Range"]).toBe("bytes 0-9/25");
    expect(firstChunk.headers["Content-Length"]).toBe("10");
    expect([...new Uint8Array(firstChunk.body)]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

    const tailChunk = await servePreviewResource("/projects/demo", "movie.webm", reader, {
      range: "bytes=20-",
      maxRangeBytes: 10,
    });
    expect(tailChunk.status).toBe(206);
    expect(tailChunk.headers["Content-Range"]).toBe("bytes 20-24/25");
    expect(tailChunk.headers["Content-Length"]).toBe("5");
    expect([...new Uint8Array(tailChunk.body)]).toEqual([20, 21, 22, 23, 24]);

    const probeChunk = await servePreviewResource("/projects/demo", "movie.webm", reader, {
      range: "bytes=0-1",
      maxRangeBytes: 10,
    });
    expect(probeChunk.status).toBe(206);
    expect(probeChunk.headers["Content-Range"]).toBe("bytes 0-1/25");
    expect(probeChunk.headers["Content-Length"]).toBe("2");
  });

  it("handles HEAD requests without reading file bytes and keeps 304/HTML/503 branches separate", async () => {
    const readBytes = vi.fn();
    const reader: PreviewFileReader = async (_rel, select) => {
      const meta = { size: 512, mtime: 99 };
      const mode = select(meta);
      if (mode === "skip") {
        return { ...meta, data: null };
      }
      readBytes();
      return { ...meta, data: new ArrayBuffer(meta.size) };
    };

    const headAsset = await servePreviewResource("/projects/demo", "clip.webm", reader, { head: true });
    expect(headAsset.status).toBe(200);
    expect(headAsset.headers["Content-Type"]).toBe("video/webm");
    expect(headAsset.headers["Content-Length"]).toBe("512");
    expect(headAsset.headers["Accept-Ranges"]).toBe("bytes");
    expect(headAsset.body.byteLength).toBe(0);
    expect(readBytes).not.toHaveBeenCalled();

    const headRange = await servePreviewResource("/projects/demo", "clip.webm", reader, {
      head: true,
      range: "bytes=0-",
      maxRangeBytes: 100,
    });
    expect(headRange.status).toBe(206);
    expect(headRange.headers["Content-Range"]).toBe("bytes 0-99/512");
    expect(headRange.headers["Content-Length"]).toBe("100");
    expect(headRange.body.byteLength).toBe(0);
    expect(readBytes).not.toHaveBeenCalled();

    const headHtml = await servePreviewResource("/projects/demo", "index.html", reader, { head: true });
    expect(headHtml.status).toBe(200);
    expect(headHtml.headers["Content-Type"]).toBe("text/html");
    expect(headHtml.body.byteLength).toBe(0);
    expect(readBytes).not.toHaveBeenCalled();

    const headNotModified = await servePreviewResource("/projects/demo", "clip.webm", reader, {
      head: true,
      ifNoneMatch: formatPreviewEtag(512, 99),
    });
    expect(headNotModified.status).toBe(304);
    expect(headNotModified.body.byteLength).toBe(0);

    const headSdk = await servePreviewResource("/projects/demo", "__spherse-sdk.js", reader, { head: true });
    expect(headSdk.status).toBe(200);
    expect(headSdk.body.byteLength).toBe(0);

    const unexpectedNullBody = await servePreviewResource("/projects/demo", "clip.webm", async (_rel, select) => {
      select({ size: 512, mtime: 99 });
      return { size: 512, mtime: 99, data: null };
    });
    expect(unexpectedNullBody.status).toBe(503);
  });

  it("restricts .spherse/attachments preview to raster images and rejects HTML/SVG uploads with 403", async () => {
    const reader = createMemoryReader({
      ".spherse/attachments/evil.html": "<html><script>alert(1)</script></html>",
      ".spherse/attachments/evil.svg": "<svg onload='alert(1)'></svg>",
      ".spherse/attachments/safe.png": "png-bytes",
    });

    expect((await servePreviewResource("/projects/demo", ".spherse/attachments/evil.html", reader)).status).toBe(403);
    expect((await servePreviewResource("/projects/demo", ".SPHERSE/attachments/evil.html", reader)).status).toBe(403);
    expect((await servePreviewResource("/projects/demo", ".Spherse/ATTACHMENTS/evil.svg", reader)).status).toBe(403);
    expect((await servePreviewResource("/projects/demo", ".spherse/attachments/evil.svg", reader)).status).toBe(403);

    const pngRes = await servePreviewResource("/projects/demo", ".spherse/attachments/safe.png", reader);
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers["Content-Type"]).toBe("image/png");
  });
});
