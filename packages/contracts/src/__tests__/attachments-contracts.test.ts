import { describe, expect, it } from "vitest";
import Fastify from "fastify";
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

  it("validates attachmentDeleteRequest and imageExportRequest through Fastify Ajv schema binding", async () => {
    const app = Fastify();
    app.delete(
      "/attachments",
      {
        schema: {
          body: schemas.attachmentDeleteRequest,
          response: { 200: schemas.okResponse },
        },
      },
      async () => ({ ok: true }),
    );
    app.post(
      "/images/export",
      {
        schema: {
          body: schemas.imageExportRequest,
          response: { 200: schemas.okResponse },
        },
      },
      async () => ({ ok: true }),
    );
    await app.ready();

    try {
      expect(
        (await app.inject({ method: "DELETE", url: "/attachments", payload: { path: ".spherse/attachments/a.png" } }))
          .statusCode,
      ).toBe(200);
      expect(
        (await app.inject({ method: "DELETE", url: "/attachments", payload: { path: "" } })).statusCode,
      ).toBe(400);
      expect(
        (await app.inject({ method: "DELETE", url: "/attachments", payload: {} })).statusCode,
      ).toBe(400);

      expect(
        (
          await app.inject({
            method: "POST",
            url: "/images/export",
            payload: { src: ".spherse/generated-images/a.png", dest: "out/a.png" },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (await app.inject({ method: "POST", url: "/images/export", payload: { src: "", dest: "out/a.png" } }))
          .statusCode,
      ).toBe(400);
      expect(
        (await app.inject({ method: "POST", url: "/images/export", payload: { src: "a.png" } })).statusCode,
      ).toBe(400);
    } finally {
      await app.close();
    }
  });
});
