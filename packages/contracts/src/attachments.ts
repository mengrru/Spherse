import { Type, type Static } from "@sinclair/typebox";

export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

const chatAttachment = Type.Object({
  type: Type.String({ minLength: 1 }),
  path: Type.String({ minLength: 1 }),
  mimeType: Type.String({ minLength: 1 }),
  width: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
  height: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
});

const attachmentUploadResponse = Type.Object({
  type: Type.Literal("image"),
  path: Type.String({ minLength: 1 }),
  mimeType: Type.String({ minLength: 1 }),
  width: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
  height: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
  bytes: Type.Integer({ minimum: 1 }),
});

const attachmentDeleteRequest = Type.Object({
  path: Type.String({ minLength: 1 }),
});

const imageExportRequest = Type.Object({
  src: Type.String({ minLength: 1 }),
  dest: Type.String({ minLength: 1 }),
});

export const schemas = {
  chatAttachment,
  attachmentUploadResponse,
  attachmentDeleteRequest,
  imageExportRequest,
} as const;

export type ChatAttachmentContract = Static<typeof chatAttachment>;
export type AttachmentUploadResponse = Static<typeof attachmentUploadResponse>;
export type AttachmentDeleteRequest = Static<typeof attachmentDeleteRequest>;
export type ImageExportRequest = Static<typeof imageExportRequest>;
