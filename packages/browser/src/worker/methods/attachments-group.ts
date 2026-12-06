import { Type } from "@sinclair/typebox";
import { parseContract, RpcErrorCode, schemas } from "@spherse/contracts";
import {
  AccessDeniedError,
  assertInsideProject,
  isPathInside,
  resolveProjectPath,
} from "@spherse/core";
import { RpcAppError } from "@spherse/rpc/host";
import { defineProjectGroup, method } from "@spherse/rpc/registry";

const ATTACHMENTS_DIR = ".spherse/attachments";
const MAX_BYTES = 5 * 1024 * 1024;

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

function randomHex4(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(2));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function requireInsideAttachments(root: string, relPath: string): string {
  const targetAbs = resolveProjectPath(root, relPath);
  assertInsideProject(root, targetAbs, relPath);
  const attachmentsRoot = resolveProjectPath(root, ATTACHMENTS_DIR);
  if (!isPathInside(attachmentsRoot, targetAbs)) {
    throw new RpcAppError(RpcErrorCode.AppAccessDenied, "Access denied");
  }
  return targetAbs;
}

export const attachmentsGroup = defineProjectGroup({
  name: "rpc-attachments",
  inject: ["project"],
  methods: {
    "attachments.upload": method(
      Type.Object({
        projectId: Type.String(),
        file: Type.Unknown(),
        filename: Type.Optional(Type.String()),
        width: Type.Optional(Type.Number()),
        height: Type.Optional(Type.Number()),
      }),
      (ctx) => {
        const project = ctx.project;
        return async (params) => {
          if (!(params.file instanceof Blob)) {
            throw new RpcAppError(
              RpcErrorCode.InvalidParams,
              "Invalid params for attachments.upload: file must be a Blob",
            );
          }
          const mimeType = params.file.type;
          if (!(mimeType in MIME_TO_EXT)) {
            throw new RpcAppError(RpcErrorCode.InvalidParams, "Unsupported media type");
          }
          if (params.file.size > MAX_BYTES) {
            throw new RpcAppError(RpcErrorCode.InvalidParams, "File too large");
          }
          const bytes = new Uint8Array(await params.file.arrayBuffer());
          const ext = MIME_TO_EXT[mimeType];
          const filename = `${Date.now()}-${randomHex4()}.${ext}`;
          const destRel = `${ATTACHMENTS_DIR}/${filename}`;
          const root = project.rootPath;
          requireInsideAttachments(root, destRel);

          await project.writeBinaryFile(destRel, bytes);

          return {
            type: "image",
            path: destRel,
            ...(params.width !== undefined ? { width: params.width } : {}),
            ...(params.height !== undefined ? { height: params.height } : {}),
            bytes: bytes.byteLength,
          };
        };
      },
    ),
    "attachments.delete": method(
      Type.Object({
        projectId: Type.String(),
        path: Type.String({ minLength: 1 }),
      }),
      (ctx) => {
        const project = ctx.project;
        return async (params) => {
          const root = project.rootPath;
          try {
            requireInsideAttachments(root, params.path);
            await project.deletePath(params.path);
          } catch (err) {
            if (err instanceof AccessDeniedError) {
              throw new RpcAppError(RpcErrorCode.AppAccessDenied, "Access denied");
            }
            throw err;
          }
          return parseContract(schemas.okResponse, { ok: true });
        };
      },
    ),
  },
});
