import { Type } from "@sinclair/typebox";
import { parseContract, RpcErrorCode, schemas, UPLOAD_ERROR_CODES } from "@spherse/contracts";
import { RpcAppError } from "@spherse/rpc/host";
import { defineProjectGroup, method } from "@spherse/rpc/registry";

export const MAX_BROWSER_UPLOAD_BYTES = 20 * 1024 * 1024;

function isQuotaExceededError(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === "QuotaExceededError";
}

function fileTooLargeError(): RpcAppError {
  return new RpcAppError(RpcErrorCode.InvalidParams, "File too large (max 20 MB)", {
    code: UPLOAD_ERROR_CODES.FILE_TOO_LARGE,
  });
}

export const contentUploadGroup = defineProjectGroup({
  name: "rpc-content-upload",
  inject: ["project"],
  methods: {
    "content.upload": method(
      Type.Object({
        projectId: Type.String(),
        dirPath: Type.Optional(Type.String()),
        file: Type.Unknown(),
        filename: Type.Optional(Type.String()),
      }),
      (ctx) => {
        const project = ctx.project;
        return async (params) => {
          if (!(params.file instanceof Blob)) {
            throw new RpcAppError(
              RpcErrorCode.InvalidParams,
              "Invalid params for content.upload: file must be a Blob",
            );
          }
          if (params.file.size > MAX_BROWSER_UPLOAD_BYTES) {
            throw fileTooLargeError();
          }
          const dirPath = params.dirPath ?? "";
          const rawFilename =
            typeof params.filename === "string"
              ? params.filename
              : params.file instanceof File
                ? params.file.name
                : "";
          await project.assertUploadDir(dirPath, rawFilename);
          const bytes = new Uint8Array(await params.file.arrayBuffer());
          if (bytes.byteLength > MAX_BROWSER_UPLOAD_BYTES) {
            throw fileTooLargeError();
          }
          try {
            const result = await project.uploadFile(dirPath, rawFilename, bytes);
            return parseContract(schemas.uploadResponse, result);
          } catch (err) {
            if (isQuotaExceededError(err)) {
              throw new RpcAppError(RpcErrorCode.AppInvalidState, "Browser storage quota exceeded");
            }
            throw err;
          }
        };
      },
    ),
  },
});
