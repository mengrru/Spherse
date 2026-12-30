import { AccessDeniedError, serverAccessPolicy, toProjectRelativePath, ValidationError } from "@spherse/core";
import { CONTENT_ERROR_CODES, parseContract, RpcErrorCode, schemas } from "@spherse/contracts";
import { RpcAppError } from "../host/index.js";
import { defineProjectGroup } from "../registry/index.js";
import { readFileContent, walkDir } from "./shared/file-content.js";

export const contentGroup = defineProjectGroup({
  name: "rpc-content",
  inject: ["project"],
  methods: {
    "content.stat": (ctx) => {
      const project = ctx.project;
      return async (params) => {
        const root = project.rootPath;
        serverAccessPolicy(root).assertRead(params.path);
        const relPath = toProjectRelativePath(root, params.path);
        const node = await project.fsPort.stat(relPath);
        if (!node) {
          throw new RpcAppError(RpcErrorCode.AppNotFound, "Not found", { code: CONTENT_ERROR_CODES.FILE_NOT_FOUND });
        }
        return parseContract(schemas.statResponse, {
          size: node.size,
          mtime: node.mtime,
          isDirectory: node.isDirectory,
        });
      };
    },
    "content.read": (ctx) => {
      const project = ctx.project;
      return async (params) => {
        const root = project.rootPath;
        serverAccessPolicy(root).assertRead(params.path);
        const relPath = toProjectRelativePath(root, params.path);
        const node = await project.fsPort.stat(relPath);
        if (!node) {
          throw new RpcAppError(RpcErrorCode.AppNotFound, "Not found", { code: CONTENT_ERROR_CODES.FILE_NOT_FOUND });
        }
        if (node.isDirectory) throw new RpcAppError(RpcErrorCode.AppInvalidState, "Path is a directory");
        const { content, binary } = await readFileContent(project.fsPort, relPath);
        return parseContract(schemas.contentResponse, { content, path: params.path, binary });
      };
    },
    "content.list": (ctx) => {
      const project = ctx.project;
      return async (params) => {
        const relativePath = params.path ?? "";
        const root = project.rootPath;
        serverAccessPolicy(root).assertRead(relativePath);
        const relPath = toProjectRelativePath(root, relativePath);
        const node = await project.fsPort.stat(relPath);
        if (!node) throw new RpcAppError(RpcErrorCode.AppNotFound, "Not found");
        if (!node.isDirectory) throw new RpcAppError(RpcErrorCode.AppInvalidState, "Path is not a directory");
        const entries = await project.fsPort.readdir(relPath);
        return parseContract(
          schemas.fileEntries,
          entries.map((entry) => ({
            name: entry.name,
            type: entry.isDirectory ? "directory" : "file",
          })),
        );
      };
    },
    "content.save": (ctx) => {
      const project = ctx.project;
      return async (params) => {
        await project.writeFile(params.path, params.content);
        return parseContract(schemas.okResponse, { ok: true });
      };
    },
    "content.rename": (ctx) => {
      const project = ctx.project;
      return async (params) => {
        await project.renamePath(params.path, params.to);
        return parseContract(schemas.okResponse, { ok: true });
      };
    },
    "content.delete": (ctx) => {
      const project = ctx.project;
      return async (params) => {
        await project.deletePath(params.path);
        return parseContract(schemas.okResponse, { ok: true });
      };
    },
    "content.mkdir": (ctx) => {
      const project = ctx.project;
      return async (params) => {
        await project.createEntry(params.path, "mkdir");
        return parseContract(schemas.okResponse, { ok: true });
      };
    },
    "content.touch": (ctx) => {
      const project = ctx.project;
      return async (params) => {
        await project.createEntry(params.path, "touch");
        return parseContract(schemas.okResponse, { ok: true });
      };
    },
    "content.fileTree": (ctx) => {
      const project = ctx.project;
      return async () => {
        const files: string[] = [];
        await walkDir(project.fsPort, "", files);
        return parseContract(schemas.fileTreeResponse, files);
      };
    },
    "attachments.delete": (ctx) => {
      const project = ctx.project;
      return async (params) => {
        try {
          await project.deleteAttachment(params.path);
        } catch (err) {
          if (err instanceof AccessDeniedError) {
            throw new RpcAppError(RpcErrorCode.AppAccessDenied, "Access denied");
          }
          if (err instanceof ValidationError) {
            throw new RpcAppError(RpcErrorCode.InvalidParams, err.message);
          }
          throw err;
        }
        return parseContract(schemas.okResponse, { ok: true });
      };
    },
  },
});
