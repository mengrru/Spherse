import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AccessDeniedError, ValidationError } from "../../../errors.js";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_FILE_ATTACHMENT_BYTES,
  sanitizeFileAttachmentName,
  validateFileAttachmentBytes,
} from "../../../services/project/attachments.js";
import { closeProject, openTempProject, type OpenedProject } from "../../helpers.js";

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00]);

describe("ProjectService attachments facade", () => {
  let opened: OpenedProject | undefined;

  afterEach(async () => {
    if (opened) await closeProject(opened);
    opened = undefined;
  });

  it("saves valid PNG and WebP attachments with magic-byte validation and 8-hex naming", async () => {
    opened = await openTempProject({ existing: true, plugins: [] });
    const project = opened.handle.project;

    const png = await project.saveAttachment(PNG_BYTES, "image/png");
    expect(png.type).toBe("image");
    expect(png.mimeType).toBe("image/png");
    expect(png.bytes).toBe(PNG_BYTES.byteLength);
    expect(png.path).toMatch(/^\.spherse\/attachments\/\d+-[0-9a-f]{8}\.png$/);
    expect(fs.existsSync(path.join(opened.root, png.path))).toBe(true);

    const webp = await project.saveAttachment(WEBP_BYTES, "application/octet-stream");
    expect(webp.mimeType).toBe("image/webp");
    expect(webp.path).toMatch(/^\.spherse\/attachments\/\d+-[0-9a-f]{8}\.webp$/);
  });

  it("rejects mismatched mime, non-image bytes, GIF, empty buffer, and oversized payloads", async () => {
    opened = await openTempProject({ existing: true, plugins: [] });
    const project = opened.handle.project;

    await expect(project.saveAttachment(new Uint8Array(), "image/png")).rejects.toBeInstanceOf(ValidationError);
    await expect(project.saveAttachment(PNG_BYTES, "image/jpeg")).rejects.toBeInstanceOf(ValidationError);
    await expect(project.saveAttachment(new TextEncoder().encode("not-an-image"), "image/png")).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(project.saveAttachment(GIF_BYTES, "image/gif")).rejects.toBeInstanceOf(ValidationError);

    const tooLarge = new Uint8Array(MAX_ATTACHMENT_BYTES + 1);
    tooLarge.set(PNG_BYTES, 0);
    await expect(project.saveAttachment(tooLarge, "image/png")).rejects.toBeInstanceOf(ValidationError);
  });

  it("deletes attachment files idempotently and refuses deleting directories or paths outside attachments", async () => {
    opened = await openTempProject({ existing: true, plugins: [] });
    const project = opened.handle.project;

    const saved = await project.saveAttachment(PNG_BYTES, "image/png");
    await project.deleteAttachment(saved.path);
    expect(fs.existsSync(path.join(opened.root, saved.path))).toBe(false);
    await expect(project.deleteAttachment(saved.path)).resolves.toBeUndefined();

    const kept = await project.saveAttachment(PNG_BYTES, "image/png");
    await expect(project.deleteAttachment(".spherse/attachments")).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(project.deleteAttachment(".spherse/attachments/")).rejects.toBeInstanceOf(AccessDeniedError);
    expect(fs.existsSync(path.join(opened.root, kept.path))).toBe(true);

    const nestedDir = path.join(opened.root, ".spherse/attachments/subdir");
    fs.mkdirSync(nestedDir, { recursive: true });
    await expect(project.deleteAttachment(".spherse/attachments/subdir")).rejects.toBeInstanceOf(AccessDeniedError);
    expect(fs.existsSync(nestedDir)).toBe(true);

    await expect(project.deleteAttachment(".spherse/generated-images/x.png")).rejects.toBeInstanceOf(
      AccessDeniedError,
    );
    await expect(project.deleteAttachment("../outside.png")).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("saves arbitrary file attachments with sanitized display name, safe extension, and inferred MIME", async () => {
    opened = await openTempProject({ existing: true, plugins: [] });
    const project = opened.handle.project;

    const pdfBytes = new TextEncoder().encode("%PDF-1.7 test");
    const pdf = await project.saveAttachment(pdfBytes, "application/octet-stream", {
      kind: "file",
      filename: "Q4 Report.PDF",
    });
    expect(pdf).toMatchObject({
      type: "file",
      mimeType: "application/pdf",
      name: "Q4 Report.PDF",
      bytes: pdfBytes.byteLength,
    });
    expect(pdf.path).toMatch(/^\.spherse\/attachments\/\d+-[0-9a-f]{8}\.pdf$/);
    expect(fs.readFileSync(path.join(opened.root, pdf.path), "utf8")).toBe("%PDF-1.7 test");

    const dotfile = await project.saveAttachment(new TextEncoder().encode("KEY=1"), "", {
      kind: "file",
      filename: ".env",
    });
    expect(dotfile).toMatchObject({
      type: "file",
      name: ".env",
      mimeType: "application/octet-stream",
    });
    expect(dotfile.path).toMatch(/^\.spherse\/attachments\/\d+-[0-9a-f]{8}$/);

    const noName = await project.saveAttachment(new TextEncoder().encode("hello"), "text/plain; charset=utf-8", {
      kind: "file",
    });
    expect(noName).toMatchObject({
      type: "file",
      name: "file",
      mimeType: "text/plain",
    });
    expect(noName.path).toMatch(/^\.spherse\/attachments\/\d+-[0-9a-f]{8}$/);
  });

  it("sanitizes path traversal, BiDi overrides, and >200-char filenames while preserving extension", () => {
    expect(MAX_FILE_ATTACHMENT_BYTES).toBe(100 * 1024 * 1024);
    expect(MAX_ATTACHMENTS_PER_MESSAGE).toBe(10);

    const bidi = sanitizeFileAttachmentName("../../evil/\u202Efdp.exe\r\n.pdf");
    expect(bidi.displayName).not.toContain("\u202E");
    expect(bidi.displayName).not.toContain("\n");
    expect(bidi.displayName).not.toContain("/");
    expect(bidi.ext).toBe("pdf");

    const longName = `${"中".repeat(250)}.PDF`;
    const truncated = sanitizeFileAttachmentName(longName);
    expect(truncated.displayName.length).toBeLessThanOrEqual(200);
    expect(truncated.displayName.endsWith(".pdf")).toBe(true);
    expect(truncated.ext).toBe("pdf");

    const emojiName = `${"😀".repeat(196)}.pdf`;
    const truncatedEmoji = sanitizeFileAttachmentName(emojiName);
    expect(truncatedEmoji.displayName.length).toBeLessThanOrEqual(200);
    expect(truncatedEmoji.displayName.endsWith(".pdf")).toBe(true);
    expect(new TextDecoder().decode(new TextEncoder().encode(truncatedEmoji.displayName))).toBe(
      truncatedEmoji.displayName,
    );
    expect(truncatedEmoji.ext).toBe("pdf");

    const unsafeExt = sanitizeFileAttachmentName("notes.中文扩展");
    expect(unsafeExt.ext).toBeUndefined();

    expect(() => validateFileAttachmentBytes(new Uint8Array())).toThrow(ValidationError);
    expect(() =>
      validateFileAttachmentBytes({ byteLength: MAX_FILE_ATTACHMENT_BYTES + 1 } as Uint8Array),
    ).toThrow(ValidationError);
  });
});
