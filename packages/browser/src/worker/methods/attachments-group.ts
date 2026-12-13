import { MAX_ATTACHMENT_BYTES, parseContract, RpcErrorCode, schemas } from "@spherse/contracts";
import { AccessDeniedError, ValidationError } from "@spherse/core";
import { RpcAppError } from "@spherse/rpc/host";
import { defineProjectGroup } from "@spherse/rpc/registry";

function mapAttachmentError(err: unknown): never {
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
        if (params.file.size > MAX_ATTACHMENT_BYTES) {
          throw new RpcAppError(RpcErrorCode.InvalidParams, "File too large");
        }
        const bytes = new Uint8Array(await params.file.arrayBuffer());
        try {
          const saved = await project.saveAttachment(bytes, params.file.type);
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
    "attachments.delete": (ctx) => {
      const project = ctx.project;
      return async (params) => {
        try {
          await project.deleteAttachment(params.path);
        } catch (err) {
          mapAttachmentError(err);
        }
        return parseContract(schemas.okResponse, { ok: true });
      };
    },
  },
});
