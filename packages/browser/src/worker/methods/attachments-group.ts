import {
  MAX_ATTACHMENT_BYTES,
  MAX_BROWSER_FILE_ATTACHMENT_BYTES,
  parseContract,
  RpcErrorCode,
  schemas,
} from "@spherse/contracts";
import { AccessDeniedError, ValidationError } from "@spherse/core";
import { RpcAppError } from "@spherse/rpc/host";
import { defineProjectGroup } from "@spherse/rpc/registry";

function isQuotaExceededError(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === "QuotaExceededError";
}

function mapAttachmentError(err: unknown): never {
  if (isQuotaExceededError(err)) {
    throw new RpcAppError(RpcErrorCode.AppInvalidState, "Browser storage quota exceeded");
  }
  if (err instanceof AccessDeniedError) {
    throw new RpcAppError(RpcErrorCode.AppAccessDenied, "Access denied");
  }
  if (err instanceof ValidationError) {
    throw new RpcAppError(RpcErrorCode.InvalidParams, err.message);
  }
  throw err;
}

export const attachmentsGroup = defineProjectGroup({
  name: "rpc-attachments",
  inject: ["project"],
  methods: {
    "attachments.upload": (ctx) => {
      const project = ctx.project;
      return async (params) => {
        if (!(params.file instanceof Blob)) {
          throw new RpcAppError(
            RpcErrorCode.InvalidParams,
            "Invalid params for attachments.upload: file must be a Blob",
          );
        }
        const kind = params.kind ?? "image";
        if (kind !== "image" && kind !== "file") {
          throw new RpcAppError(RpcErrorCode.InvalidParams, "Invalid attachment kind");
        }
        const maxBytes = kind === "file" ? MAX_BROWSER_FILE_ATTACHMENT_BYTES : MAX_ATTACHMENT_BYTES;
        const tooLargeMessage = kind === "file" ? "File too large (max 20 MB)" : "File too large";
        if (params.file.size > maxBytes) {
          throw new RpcAppError(RpcErrorCode.InvalidParams, tooLargeMessage);
        }
        const bytes = new Uint8Array(await params.file.arrayBuffer());
        if (bytes.byteLength > maxBytes) {
          throw new RpcAppError(RpcErrorCode.InvalidParams, tooLargeMessage);
        }
        const filename =
          typeof params.filename === "string"
            ? params.filename
            : params.file instanceof File
              ? params.file.name
              : undefined;
        try {
          const saved = await project.saveAttachment(bytes, params.file.type, {
            kind,
            filename,
          });
          if (saved.type === "file") {
            return parseContract(schemas.attachmentUploadResponse, {
              type: saved.type,
              path: saved.path,
              mimeType: saved.mimeType,
              name: saved.name,
              bytes: saved.bytes,
            });
          }
          const width =
            typeof params.width === "number" && Number.isFinite(params.width) && params.width > 0
              ? params.width
              : undefined;
          const height =
            typeof params.height === "number" && Number.isFinite(params.height) && params.height > 0
              ? params.height
              : undefined;
          return parseContract(schemas.attachmentUploadResponse, {
            type: saved.type,
            path: saved.path,
            mimeType: saved.mimeType,
            ...(width !== undefined ? { width } : {}),
            ...(height !== undefined ? { height } : {}),
            bytes: saved.bytes,
          });
        } catch (err) {
          mapAttachmentError(err);
        }
      };
    },
  },
});
