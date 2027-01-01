import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Fastify from "fastify";
import multipart from "@fastify/multipart";
import type { FastifyRequest } from "fastify";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_FILE_ATTACHMENT_BYTES,
} from "@spherse/contracts";
import { registerAttachmentsRoutes } from "../routes/attachments.js";
import type { ProjectRegistry } from "../registry.js";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89,
]);

function buildMultipart(
  fields: Array<{ name: string; value: string | Buffer; filename?: string; contentType?: string }>,
  boundary = "----spherse-test-boundary",
): { body: Buffer; contentType: string } {
  const parts: Buffer[] = [];
  for (const f of fields) {
    let header = `--${boundary}\r\nContent-Disposition: form-data; name="${f.name}"`;
    if (f.filename) header += `; filename="${f.filename}"`;
    header += "\r\n";
    if (f.contentType) header += `Content-Type: ${f.contentType}\r\n`;
    header += "\r\n";
    parts.push(Buffer.from(header));
    parts.push(Buffer.isBuffer(f.value) ? f.value : Buffer.from(f.value));
    parts.push(Buffer.from("\r\n"));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    body: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

describe("attachments routes (real ProjectService contract)", () => {
  let tmpDir: string;
  let project: TestProject;
  let app: Fastify.FastifyInstance;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-attachments-"));
    project = await openTestProject(tmpDir, { projectName: "Attachments" });
    app = Fastify();
    await app.register(multipart, { limits: { fileSize: 100 * 1024 * 1024 } });
    app.addHook("preHandler", async (req: FastifyRequest) => {
      req.project = project;
    });
    registerAttachmentsRoutes(app, {} as ProjectRegistry);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await closeTestProject(project);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("uploads a valid image and writes it under .spherse/attachments with mimeType", async () => {
    const { body, contentType } = buildMultipart([
      { name: "width", value: "1" },
      { name: "height", value: "1" },
      { name: "file", value: PNG_BYTES, filename: "test.png", contentType: "image/png" },
    ]);
    const res = await app.inject({
      method: "POST",
      url: "/api/projects/p1/attachments",
      headers: { "content-type": contentType, "content-length": String(body.length) },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.type).toBe("image");
    expect(json.mimeType).toBe("image/png");
    expect(json.path).toMatch(/^\.spherse\/attachments\/\d+-[0-9a-f]{8}\.png$/);
    expect(json.bytes).toBe(PNG_BYTES.length);
    expect(json.width).toBe(1);
    expect(json.height).toBe(1);
    const written = fs.readFileSync(path.join(tmpDir, json.path));
    expect(written.equals(PNG_BYTES)).toBe(true);
  });

  it("drains unexpected multipart file fields without hanging and ignores blank or non-positive dimensions", async () => {
    const { body, contentType } = buildMultipart([
      { name: "width", value: "" },
      { name: "height", value: "-5" },
      { name: "other", value: Buffer.alloc(64 * 1024, 0x41), filename: "skip.bin", contentType: "application/octet-stream" },
      { name: "file", value: PNG_BYTES, filename: "ok.png", contentType: "image/png" },
    ]);
    const res = await app.inject({
      method: "POST",
      url: "/api/projects/p1/attachments",
      headers: { "content-type": contentType, "content-length": String(body.length) },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.mimeType).toBe("image/png");
    expect(json.width).toBeUndefined();
    expect(json.height).toBeUndefined();
  });

  it("rejects a non-image mimeType and spoofed image bytes", async () => {
    const { body, contentType } = buildMultipart([
      { name: "file", value: Buffer.from("plain"), filename: "t.txt", contentType: "text/plain" },
    ]);
    const res = await app.inject({
      method: "POST",
      url: "/api/projects/p1/attachments",
      headers: { "content-type": contentType, "content-length": String(body.length) },
      payload: body,
    });
    expect(res.statusCode).toBe(400);

    const spoofed = buildMultipart([
      { name: "file", value: Buffer.from("not actually png"), filename: "fake.png", contentType: "image/png" },
    ]);
    const spoofRes = await app.inject({
      method: "POST",
      url: "/api/projects/p1/attachments",
      headers: { "content-type": spoofed.contentType, "content-length": String(spoofed.body.length) },
      payload: spoofed.body,
    });
    expect(spoofRes.statusCode).toBe(400);
  });

  it("rejects an upload exceeding the image size limit early when kind=image arrives before file", async () => {
    const tooLarge = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1, 0);
    const { body, contentType } = buildMultipart([
      { name: "kind", value: "image" },
      { name: "file", value: tooLarge, filename: "big.png", contentType: "image/png" },
    ]);
    const res = await app.inject({
      method: "POST",
      url: "/api/projects/p1/attachments",
      headers: { "content-type": contentType, "content-length": String(body.length) },
      payload: body,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/too large/i);
  });

  it("keeps @spherse/contracts attachment limits aligned with core runtime behavior", async () => {
    expect(MAX_ATTACHMENT_BYTES).toBe(5 * 1024 * 1024);
    expect(MAX_FILE_ATTACHMENT_BYTES).toBe(100 * 1024 * 1024);
    expect(MAX_ATTACHMENTS_PER_MESSAGE).toBe(10);

    const exactImageLimit = new Uint8Array(MAX_ATTACHMENT_BYTES);
    exactImageLimit.set(PNG_BYTES, 0);
    const saved = await project.handle.project.saveAttachment(exactImageLimit, "image/png");
    expect(saved.bytes).toBe(MAX_ATTACHMENT_BYTES);
    await project.handle.project.deleteAttachment(saved.path);

    const overImageLimit = new Uint8Array(MAX_ATTACHMENT_BYTES + 1);
    overImageLimit.set(PNG_BYTES, 0);
    await expect(project.handle.project.saveAttachment(overImageLimit, "image/png")).rejects.toThrow(
      /too large/i,
    );
  });

  it("rejects an upload with no file part", async () => {
    const { body, contentType } = buildMultipart([{ name: "width", value: "10" }]);
    const res = await app.inject({
      method: "POST",
      url: "/api/projects/p1/attachments",
      headers: { "content-type": contentType, "content-length": String(body.length) },
      payload: body,
    });
    expect(res.statusCode).toBe(400);
  });

  it("uploads an arbitrary file when kind=file, preserving safe extension and display name without image dimensions", async () => {
    const pdfBytes = Buffer.from("%PDF-1.7 sample content");
    const { body, contentType } = buildMultipart([
      { name: "kind", value: "file" },
      { name: "width", value: "100" },
      { name: "file", value: pdfBytes, filename: "Quarterly Report.PDF", contentType: "application/octet-stream" },
    ]);
    const res = await app.inject({
      method: "POST",
      url: "/api/projects/p1/attachments",
      headers: { "content-type": contentType, "content-length": String(body.length) },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.type).toBe("file");
    expect(json.name).toBe("Quarterly Report.PDF");
    expect(json.mimeType).toBe("application/pdf");
    expect(json.bytes).toBe(pdfBytes.length);
    expect(json.path).toMatch(/^\.spherse\/attachments\/\d+-[0-9a-f]{8}\.pdf$/);
    expect(json.width).toBeUndefined();
    expect(json.height).toBeUndefined();
    expect(fs.readFileSync(path.join(tmpDir, json.path)).equals(pdfBytes)).toBe(true);
  });

  it("rejects invalid or duplicate kind fields and empty file uploads", async () => {
    const invalidKind = buildMultipart([
      { name: "kind", value: "audio" },
      { name: "file", value: Buffer.from("abc"), filename: "a.mp3", contentType: "audio/mpeg" },
    ]);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/projects/p1/attachments",
          headers: { "content-type": invalidKind.contentType, "content-length": String(invalidKind.body.length) },
          payload: invalidKind.body,
        })
      ).statusCode,
    ).toBe(400);

    const dupKind = buildMultipart([
      { name: "kind", value: "file" },
      { name: "kind", value: "image" },
      { name: "file", value: PNG_BYTES, filename: "a.png", contentType: "image/png" },
    ]);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/projects/p1/attachments",
          headers: { "content-type": dupKind.contentType, "content-length": String(dupKind.body.length) },
          payload: dupKind.body,
        })
      ).statusCode,
    ).toBe(400);

    const emptyFile = buildMultipart([
      { name: "kind", value: "file" },
      { name: "file", value: Buffer.alloc(0), filename: "empty.txt", contentType: "text/plain" },
    ]);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/projects/p1/attachments",
          headers: { "content-type": emptyFile.contentType, "content-length": String(emptyFile.body.length) },
          payload: emptyFile.body,
        })
      ).statusCode,
    ).toBe(400);
  });
});
