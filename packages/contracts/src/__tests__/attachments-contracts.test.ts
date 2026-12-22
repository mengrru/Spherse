import { describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import { MAX_ATTACHMENT_BYTES, parseApiResponse, parseContract, rpcMethodSchemas, schemas } from "../index.js";

describe("attachments and image export contracts", () => {
  it("exposes MAX_ATTACHMENT_BYTES as 5 MB", () => {
    expect(MAX_ATTACHMENT_BYTES).toBe(5 * 1024 * 1024);
  });

  it("validates chatAttachment with optional positive dimensions and rejects empty/invalid fields", () => {
    const valid = {
      type: "image",
      path: ".spherse/attachments/1-abcdef12.png",
      mimeType: "image/png",
      width: 640,
      height: 480,
    };
    expect(parseContract(schemas.chatAttachment, valid)).toEqual(valid);
    expect(
      parseContract(schemas.chatAttachment, {
        type: "image",
        path: ".spherse/attachments/1-abcdef12.png",
        mimeType: "image/png",
      }),
    ).toEqual({
      type: "image",
      path: ".spherse/attachments/1-abcdef12.png",
      mimeType: "image/png",
    });

    for (const invalid of [
      { type: "image", path: "", mimeType: "image/png" },
      { type: "image", path: ".spherse/attachments/a.png", mimeType: "" },
      { type: "", path: ".spherse/attachments/a.png", mimeType: "image/png" },
      { type: "image", path: ".spherse/attachments/a.png", mimeType: "image/png", width: 0 },
      { type: "image", path: ".spherse/attachments/a.png", mimeType: "image/png", height: -1 },
    ]) {
      expect(() => parseContract(schemas.chatAttachment, invalid)).toThrow(/Invalid payload/);
    }
  });

  it("validates attachmentUploadResponse and shares the exact schema with rpcMethodSchemas", () => {
    expect(rpcMethodSchemas["attachments.upload"].result).toBe(schemas.attachmentUploadResponse);

    const valid = {
      type: "image" as const,
      path: ".spherse/attachments/1-abcdef12.webp",
      mimeType: "image/webp",
      width: 100,
      height: 200,
      bytes: 1234,
    };
    expect(parseApiResponse(schemas.attachmentUploadResponse, valid)).toEqual(valid);

    for (const invalid of [
      { type: "image", path: ".spherse/attachments/1.png", bytes: 10 },
      { type: "image", path: "", mimeType: "image/png", bytes: 10 },
      { type: "image", path: ".spherse/attachments/1.png", mimeType: "image/png", bytes: 0 },
      { type: "image", path: ".spherse/attachments/1.png", mimeType: "image/png", bytes: 1.5 },
      { type: "image", path: ".spherse/attachments/1.png", mimeType: "image/png", bytes: 10, width: 0 },
    ]) {
      expect(() => parseApiResponse(schemas.attachmentUploadResponse, invalid)).toThrow(/Invalid payload/);
    }
  });

  it("validates attachments.delete and images.export RPC params strictly", () => {
    const delParams = rpcMethodSchemas["attachments.delete"].params;
    expect(Value.Check(delParams, { projectId: "p1", path: ".spherse/attachments/a.png" })).toBe(true);
    expect(Value.Check(delParams, { projectId: "p1", path: "" })).toBe(false);
    expect(Value.Check(delParams, { projectId: "p1" })).toBe(false);
    expect(Value.Check(delParams, { projectId: "p1", path: "a.png", extra: 1 })).toBe(false);

    const exportParams = rpcMethodSchemas["images.export"].params;
    expect(
      Value.Check(exportParams, {
        projectId: "p1",
        src: ".spherse/generated-images/a.png",
        dest: "out/a.png",
      }),
    ).toBe(true);
    expect(Value.Check(exportParams, { projectId: "p1", src: "", dest: "out/a.png" })).toBe(false);
    expect(Value.Check(exportParams, { projectId: "p1", src: "a.png" })).toBe(false);
    expect(
      Value.Check(exportParams, { projectId: "p1", src: "a.png", dest: "b.png", extra: true }),
    ).toBe(false);
  });
});
