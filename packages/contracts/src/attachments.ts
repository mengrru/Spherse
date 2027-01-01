import { Type, type Static } from "@sinclair/typebox";

export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_FILE_ATTACHMENT_BYTES = 100 * 1024 * 1024;
export const MAX_BROWSER_FILE_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;

const chatAttachment = Type.Object({
  type: Type.String({ minLength: 1, maxLength: 32 }),
  path: Type.String({ minLength: 1, maxLength: 512 }),
  mimeType: Type.String({ minLength: 1, maxLength: 128 }),
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  size: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_FILE_ATTACHMENT_BYTES })),
  width: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
  height: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
});

const attachmentUploadResponse = Type.Object({
  type: Type.Union([Type.Literal("image"), Type.Literal("file")]),
  path: Type.String({ minLength: 1 }),
  mimeType: Type.String({ minLength: 1 }),
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  width: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
  height: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
  bytes: Type.Integer({ minimum: 1 }),
});

export const schemas = {
  chatAttachment,
  attachmentUploadResponse,
} as const;

export type ChatAttachmentContract = Static<typeof chatAttachment>;
export type AttachmentUploadResponse = Static<typeof attachmentUploadResponse>;
