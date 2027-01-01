import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createImageAttachmentProcessor } from "../../../../services/session/attachments/image-processor.js";
import { MAX_ATTACHMENT_BYTES } from "../../../../services/project/attachments.js";
import { NodeFsPort } from "@spherse/storage/node";
import { AccessDeniedError, ValidationError } from "../../../../errors.js";

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89,
]);

describe("image attachment processor", () => {
  let tmpDir: string;
  let processor = createImageAttachmentProcessor();

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wb-img-att-"));
    processor = createImageAttachmentProcessor();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("validates image under .spherse/attachments and returns [] (two-round on-demand loading)", async () => {
    const attachmentsDir = path.join(tmpDir, ".spherse", "attachments");
    fs.mkdirSync(attachmentsDir, { recursive: true });
    fs.writeFileSync(path.join(attachmentsDir, "test.png"), PNG_BYTES);

    const blocks = await processor.preprocess({
      projectRoot: tmpDir,
      fsPort: new NodeFsPort(tmpDir),
      attachment: {
        type: "image",
        path: ".spherse/attachments/test.png",
        mimeType: "image/png",
      },
    });

    expect(blocks).toEqual([]);
  });

  it("is registered under the image type", () => {
    expect(processor.type).toBe("image");
  });

  it("rejects non-image extensions, missing files, empty files, and oversized images", async () => {
    const attachmentsDir = path.join(tmpDir, ".spherse", "attachments");
    fs.mkdirSync(attachmentsDir, { recursive: true });
    fs.writeFileSync(path.join(attachmentsDir, "doc.pdf"), "%PDF-1.7");
    fs.writeFileSync(path.join(attachmentsDir, "empty.png"), Buffer.alloc(0));
    fs.writeFileSync(path.join(attachmentsDir, "huge.png"), Buffer.alloc(MAX_ATTACHMENT_BYTES + 1, 0));
    const fsPort = new NodeFsPort(tmpDir);

    await expect(
      processor.preprocess({
        projectRoot: tmpDir,
        fsPort,
        attachment: { type: "image", path: ".spherse/attachments/doc.pdf", mimeType: "image/png" },
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      processor.preprocess({
        projectRoot: tmpDir,
        fsPort,
        attachment: { type: "image", path: ".spherse/attachments/missing.png", mimeType: "image/png" },
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      processor.preprocess({
        projectRoot: tmpDir,
        fsPort,
        attachment: { type: "image", path: ".spherse/attachments/empty.png", mimeType: "image/png" },
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      processor.preprocess({
        projectRoot: tmpDir,
        fsPort,
        attachment: { type: "image", path: ".spherse/attachments/huge.png", mimeType: "image/png" },
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("throws when path is outside .spherse/attachments (project root)", async () => {
    fs.writeFileSync(path.join(tmpDir, "evil.png"), PNG_BYTES);

    await expect(
      processor.preprocess({
        projectRoot: tmpDir,
        fsPort: new NodeFsPort(tmpDir),
        attachment: { type: "image", path: "evil.png", mimeType: "image/png" },
      }),
    ).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("throws when path is under a different .spherse subdir", async () => {
    const otherDir = path.join(tmpDir, ".spherse", "generated-images");
    fs.mkdirSync(otherDir, { recursive: true });
    fs.writeFileSync(path.join(otherDir, "x.png"), PNG_BYTES);

    await expect(
      processor.preprocess({
        projectRoot: tmpDir,
        fsPort: new NodeFsPort(tmpDir),
        attachment: {
          type: "image",
          path: ".spherse/generated-images/x.png",
          mimeType: "image/png",
        },
      }),
    ).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("throws on path traversal escaping the project root", async () => {
    await expect(
      processor.preprocess({
        projectRoot: tmpDir,
        fsPort: new NodeFsPort(tmpDir),
        attachment: { type: "image", path: "../outside.png", mimeType: "image/png" },
      }),
    ).rejects.toBeInstanceOf(AccessDeniedError);
  });
});
