import { Type, type Static } from "@sinclair/typebox";

export const UPLOAD_ERROR_CODES = {
  FILE_TOO_LARGE: "file_too_large",
} as const;

export const schemas = {
  uploadResponse: Type.Object({
    path: Type.String(),
    bytes: Type.Integer(),
    renamed: Type.Boolean(),
  }),
} as const;

export type UploadResponse = Static<typeof schemas.uploadResponse>;
