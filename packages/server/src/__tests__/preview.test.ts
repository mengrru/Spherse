import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { resolveOsPath } from "@spherse/core/node";
import { formatPreviewEtag, PREVIEW_MAX_HTML_BYTES } from "@spherse/sdk/preview";
import { registerPreviewRoutes } from "../routes/preview.js";
import type { FastifyRequest } from "fastify";
import type { ProjectRecord, ProjectRegistry } from "../registry.js";

describe("preview route", () => {
  let tmpDir: string;
  let app: Fastify.FastifyInstance;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-preview-"));
    fs.writeFileSync(path.join(tmpDir, "icon.svg"), "<svg></svg>");
    fs.writeFileSync(path.join(tmpDir, "pic.png"), Buffer.from([0x89, 0x50]));
    fs.writeFileSync(path.join(tmpDir, "style.css"), "body{}");
    fs.writeFileSync(path.join(tmpDir, "font.woff2"), Buffer.from([0x00]));

    app = Fastify();
    app.addHook("preHandler", async (req: FastifyRequest) => {
      req.project = { handle: { project: { rootPath: tmpDir } } } as unknown as ProjectRecord;
    });
    registerPreviewRoutes(app, {} as ProjectRegistry);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("serves an svg with correct content-type and no-cache cache header", async () => {
    const res = await app.inject({ method: "GET", url: "/api/projects/p1/preview/icon.svg" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/svg+xml");
    expect(res.headers["cache-control"]).toBe("no-cache");
    expect(res.headers["cache-control"]).toBe("no-cache");
    expect(res.headers.etag).toMatch(/^"\d+-\d+(\.\d+)?"$/);
  });

  it("serves a png with no-cache cache header", async () => {
    const res = await app.inject({ method: "GET", url: "/api/projects/p1/preview/pic.png" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["cache-control"]).toBe("no-cache");
    expect(res.headers.etag).toMatch(/^"\d+-\d+(\.\d+)?"$/);
  });

  it("applies no-cache to css and font assets too", async () => {
    const css = await app.inject({ method: "GET", url: "/api/projects/p1/preview/style.css" });
    expect(css.statusCode).toBe(200);
    expect(css.headers["cache-control"]).toBe("no-cache");
    expect(css.headers.etag).toMatch(/^"\d+-\d+(\.\d+)?"$/);

    const font = await app.inject({ method: "GET", url: "/api/projects/p1/preview/font.woff2" });
    expect(font.statusCode).toBe(200);
    expect(font.headers["cache-control"]).toBe("no-cache");
    expect(font.headers.etag).toMatch(/^"\d+-\d+(\.\d+)?"$/);
  });

  it("returns 304 when If-None-Match matches the current etag and omits the body", async () => {
    const first = await app.inject({ method: "GET", url: "/api/projects/p1/preview/icon.svg" });
    const etag = first.headers.etag;
    expect(etag).toBeTruthy();

    const revalidate = await app.inject({
      method: "GET",
      url: "/api/projects/p1/preview/icon.svg",
      headers: { "if-none-match": etag! },
    });
    expect(revalidate.statusCode).toBe(304);
    expect(revalidate.headers["cache-control"]).toBe("no-cache");
    expect(revalidate.headers.etag).toBe(etag);
    expect(revalidate.body).toBe("");
  });

  it("returns 200 with a new etag after the file is modified", async () => {
    const iconPath = path.join(tmpDir, "icon.svg");
    const original = fs.readFileSync(iconPath, "utf8");

    const first = await app.inject({ method: "GET", url: "/api/projects/p1/preview/icon.svg" });
    const oldEtag = first.headers.etag;

    fs.writeFileSync(iconPath, "<svg>updated</svg>");

    const second = await app.inject({
      method: "GET",
      url: "/api/projects/p1/preview/icon.svg",
      headers: { "if-none-match": oldEtag! },
    });
    expect(second.statusCode).toBe(200);
    expect(second.headers.etag).not.toBe(oldEtag);
    expect(second.body).toBe("<svg>updated</svg>");

    fs.writeFileSync(iconPath, original);
  });

  it("ignores the cache-bust version query param", async () => {
    const res = await app.inject({ method: "GET", url: "/api/projects/p1/preview/icon.svg?v=3" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("<svg></svg>");
  });

  it("rejects disallowed extensions", async () => {
    fs.writeFileSync(path.join(tmpDir, "notes.txt"), "hi");
    const res = await app.inject({ method: "GET", url: "/api/projects/p1/preview/notes.txt" });
    expect(res.statusCode).toBe(403);
  });

  it("returns 404 for a missing allowed file", async () => {
    const res = await app.inject({ method: "GET", url: "/api/projects/p1/preview/missing.svg" });
    expect(res.statusCode).toBe(404);
  });

  it("serves a file via __ticket/<ticket>/ path prefix and resolves the correct underlying file", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/projects/p1/preview/__ticket/some-ticket/icon.svg",
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/svg+xml");
    expect(res.body).toBe("<svg></svg>");
  });

  it("supports nested directories through the __ticket/ path prefix", async () => {
    fs.mkdirSync(path.join(tmpDir, "assets"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "assets", "nested.png"), Buffer.from([0x89, 0x50]));
    const res = await app.inject({
      method: "GET",
      url: "/api/projects/p1/preview/__ticket/some-ticket/assets/nested.png",
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
  });

  it("serves the SDK bundle at the reserved filename with javascript content-type", async () => {
    const res = await app.inject({ method: "GET", url: "/api/projects/p1/preview/__spherse-sdk.js" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/javascript");
    expect(res.headers["cache-control"]).toBe("no-cache");
    expect(res.body).toContain("window.spherse");
  });

  it("serves the SDK bundle at the reserved filename under __ticket/ prefix and nested dirs", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/projects/p1/preview/__ticket/some-ticket/sub/__spherse-sdk.js",
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/javascript");
    expect(res.body).toContain("window.spherse");
  });

  it("injects the SDK script tag into served HTML", async () => {
    fs.writeFileSync(
      path.join(tmpDir, "card.html"),
      "<html><head><title>x</title></head><body>hi</body></html>",
    );
    const res = await app.inject({ method: "GET", url: "/api/projects/p1/preview/card.html" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/html");
    expect(res.body).toContain('<script src="__spherse-sdk.js" data-spherse-sdk></script>');
    // script goes into <head>, before existing content
    expect(res.body.indexOf("data-spherse-sdk")).toBeLessThan(res.body.indexOf("<title>"));
  });

  it("does not double-inject HTML that already carries the SDK marker", async () => {
    const pre = '<html><head><script src="x.js" data-spherse-sdk></script></head><body>hi</body></html>';
    fs.writeFileSync(path.join(tmpDir, "marked.html"), pre);
    const res = await app.inject({ method: "GET", url: "/api/projects/p1/preview/marked.html" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(pre);
  });

  it("leaves non-HTML assets untouched (no SDK injection)", async () => {
    const res = await app.inject({ method: "GET", url: "/api/projects/p1/preview/icon.svg" });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("data-spherse-sdk");
  });

  it("serves mp3 files with audio/mpeg content-type", async () => {
    fs.writeFileSync(path.join(tmpDir, "song.mp3"), Buffer.alloc(100, 0xff));
    const res = await app.inject({ method: "GET", url: "/api/projects/p1/preview/song.mp3" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("audio/mpeg");
    expect(res.headers["accept-ranges"]).toBe("bytes");
  });

  it("serves mp4 files with video/mp4 content-type", async () => {
    fs.writeFileSync(path.join(tmpDir, "clip.mp4"), Buffer.alloc(100, 0x00));
    const res = await app.inject({ method: "GET", url: "/api/projects/p1/preview/clip.mp4" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("video/mp4");
    expect(res.headers["accept-ranges"]).toBe("bytes");
    expect(res.headers["content-length"]).toBe("100");
  });

  it("serves webm files with video/webm content-type, Content-Length, and HEAD support", async () => {
    fs.writeFileSync(path.join(tmpDir, "demo.webm"), Buffer.alloc(256, 0x1a));
    const getRes = await app.inject({ method: "GET", url: "/api/projects/p1/preview/demo.webm" });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.headers["content-type"]).toBe("video/webm");
    expect(getRes.headers["accept-ranges"]).toBe("bytes");
    expect(getRes.headers["content-length"]).toBe("256");

    const headRes = await app.inject({ method: "HEAD", url: "/api/projects/p1/preview/demo.webm" });
    expect(headRes.statusCode).toBe(200);
    expect(headRes.headers["content-type"]).toBe("video/webm");
    expect(headRes.headers["accept-ranges"]).toBe("bytes");
    expect(headRes.headers["content-length"]).toBe("256");
    expect(headRes.body).toBe("");

    const headRangeRes = await app.inject({
      method: "HEAD",
      url: "/api/projects/p1/preview/demo.webm",
      headers: { range: "bytes=0-63" },
    });
    expect(headRangeRes.statusCode).toBe(206);
    expect(headRangeRes.headers["content-range"]).toBe("bytes 0-63/256");
    expect(headRangeRes.headers["content-length"]).toBe("64");
    expect(headRangeRes.body).toBe("");

    const headTicketRes = await app.inject({
      method: "HEAD",
      url: "/api/projects/p1/preview/__ticket/some-ticket/demo.webm",
    });
    expect(headTicketRes.statusCode).toBe(200);
    expect(headTicketRes.headers["content-type"]).toBe("video/webm");
    expect(headTicketRes.headers["content-length"]).toBe("256");
    expect(headTicketRes.body).toBe("");
  });

  it("handles HEAD requests for HTML without reading file body", async () => {
    fs.writeFileSync(path.join(tmpDir, "head-check.html"), "<html><head></head><body>ok</body></html>");
    const readFileSpy = vi.spyOn(fsPromises, "readFile");
    try {
      const res = await app.inject({ method: "HEAD", url: "/api/projects/p1/preview/head-check.html" });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toBe("text/html");
      expect(res.body).toBe("");
      expect(readFileSpy).not.toHaveBeenCalled();
    } finally {
      readFileSpy.mockRestore();
    }
  });

  it("returns 206 Partial Content for a valid range request", async () => {
    const data = Buffer.alloc(1000, 0xab);
    fs.writeFileSync(path.join(tmpDir, "range-test.mp4"), data);
    const res = await app.inject({
      method: "GET",
      url: "/api/projects/p1/preview/range-test.mp4",
      headers: { range: "bytes=0-99" },
    });
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-type"]).toBe("video/mp4");
    expect(res.headers["accept-ranges"]).toBe("bytes");
    expect(res.headers["content-range"]).toBe("bytes 0-99/1000");
    expect(res.headers["content-length"]).toBe("100");
    expect(res.rawPayload.length).toBe(100);
  });

  it("supports open-ended range (bytes=500-)", async () => {
    const data = Buffer.alloc(1000, 0xcd);
    fs.writeFileSync(path.join(tmpDir, "open-end.mp3"), data);
    const res = await app.inject({
      method: "GET",
      url: "/api/projects/p1/preview/open-end.mp3",
      headers: { range: "bytes=500-" },
    });
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-range"]).toBe("bytes 500-999/1000");
    expect(res.headers["content-length"]).toBe("500");
  });

  it("supports suffix range (bytes=-200)", async () => {
    const data = Buffer.alloc(1000, 0xef);
    fs.writeFileSync(path.join(tmpDir, "suffix-range.mp4"), data);
    const res = await app.inject({
      method: "GET",
      url: "/api/projects/p1/preview/suffix-range.mp4",
      headers: { range: "bytes=-200" },
    });
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-range"]).toBe("bytes 800-999/1000");
    expect(res.headers["content-length"]).toBe("200");
  });

  it("ignores an invalid range and returns 200 with full content", async () => {
    const data = Buffer.alloc(100, 0x01);
    fs.writeFileSync(path.join(tmpDir, "bad-range.mp3"), data);
    const res = await app.inject({
      method: "GET",
      url: "/api/projects/p1/preview/bad-range.mp3",
      headers: { range: "bytes=999999-" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["accept-ranges"]).toBe("bytes");
    expect(res.rawPayload.length).toBe(100);
  });

  it("does not apply Range handling to HTML files", async () => {
    fs.writeFileSync(
      path.join(tmpDir, "range.html"),
      "<html><head></head><body>hi</body></html>",
    );
    const res = await app.inject({
      method: "GET",
      url: "/api/projects/p1/preview/range.html",
      headers: { range: "bytes=0-2" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["accept-ranges"]).toBeUndefined();
  });

  it("hands fs the OS-resolved absolute path (backslash separators fold before the fs call)", async () => {
    fs.mkdirSync(path.join(tmpDir, "os-dir"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "os-dir", "nested.png"), Buffer.from([0x89, 0x50]));
    const statSpy = vi.spyOn(fsPromises, "stat");
    try {
      const res = await app.inject({
        method: "GET",
        url: `/api/projects/p1/preview/${encodeURIComponent("os-dir\\nested.png")}`,
      });
      expect(res.statusCode).toBe(200);
      expect(statSpy.mock.calls.map(([target]) => target)).toContain(
        resolveOsPath(tmpDir, "os-dir\\nested.png", path.posix),
      );
      expect(statSpy.mock.calls.map(([target]) => target)).toContain(path.join(tmpDir, "os-dir", "nested.png"));
    } finally {
      statSpy.mockRestore();
    }
  });

  it("returns 404 for directories matching allowed extensions without reading or returning 304", async () => {
    const svgDir = path.join(tmpDir, "dir.svg");
    const htmlDir = path.join(tmpDir, "dir.html");
    fs.mkdirSync(svgDir, { recursive: true });
    fs.mkdirSync(htmlDir, { recursive: true });
    const htmlDirStat = fs.statSync(htmlDir);
    const readFileSpy = vi.spyOn(fsPromises, "readFile");
    try {
      const svgRes = await app.inject({ method: "GET", url: "/api/projects/p1/preview/dir.svg" });
      expect(svgRes.statusCode).toBe(404);

      const htmlRes = await app.inject({
        method: "GET",
        url: "/api/projects/p1/preview/dir.html",
        headers: { "if-none-match": formatPreviewEtag(htmlDirStat.size, htmlDirStat.mtimeMs) },
      });
      expect(htmlRes.statusCode).toBe(404);
      expect(readFileSpy).not.toHaveBeenCalled();
    } finally {
      readFileSpy.mockRestore();
    }
  });

  it("returns 413 for oversized HTML files without buffering them into memory", async () => {
    const hugePath = path.join(tmpDir, "huge.html");
    fs.writeFileSync(hugePath, "<html></html>");
    const realStat = fsPromises.stat.bind(fsPromises);
    const statSpy = vi.spyOn(fsPromises, "stat").mockImplementation(async (target) => {
      const result = await realStat(target);
      if (String(target) === hugePath) {
        return Object.assign(Object.create(Object.getPrototypeOf(result)), result, {
          size: PREVIEW_MAX_HTML_BYTES + 1,
          mtimeMs: 0,
          isFile: () => true,
        });
      }
      return result;
    });
    const readFileSpy = vi.spyOn(fsPromises, "readFile");
    try {
      const res = await app.inject({
        method: "GET",
        url: "/api/projects/p1/preview/huge.html",
        headers: { "if-none-match": formatPreviewEtag(PREVIEW_MAX_HTML_BYTES + 1, 0) },
      });
      expect(res.statusCode).toBe(413);
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(readFileSpy).not.toHaveBeenCalled();
    } finally {
      readFileSpy.mockRestore();
      statSpy.mockRestore();
    }
  });

  it("restricts .spherse/attachments preview to raster images and blocks HTML/SVG/JS uploads with 403", async () => {
    const attachDir = path.join(tmpDir, ".spherse", "attachments");
    fs.mkdirSync(attachDir, { recursive: true });
    fs.writeFileSync(path.join(attachDir, "evil.html"), "<html><script>alert(1)</script></html>");
    fs.writeFileSync(path.join(attachDir, "evil.svg"), "<svg onload='alert(1)'></svg>");
    fs.writeFileSync(path.join(attachDir, "evil.js"), "alert(1)");
    fs.writeFileSync(path.join(attachDir, "safe.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    expect((await app.inject({ method: "GET", url: "/api/projects/p1/preview/.spherse/attachments/evil.html" })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/projects/p1/preview/.SPHERSE/attachments/evil.html" })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/projects/p1/preview/.Spherse/ATTACHMENTS/evil.svg" })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/projects/p1/preview/.spherse/attachments/evil.svg" })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/projects/p1/preview/.spherse/attachments/evil.js" })).statusCode).toBe(403);

    const pngRes = await app.inject({ method: "GET", url: "/api/projects/p1/preview/.spherse/attachments/safe.png" });
    expect(pngRes.statusCode).toBe(200);
    expect(pngRes.headers["content-type"]).toBe("image/png");
  });
});
