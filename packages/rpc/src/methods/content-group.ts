import { Type } from "@sinclair/typebox";
import { serverAccessPolicy, toProjectRelativePath } from "@spherse/core";
import { CONTENT_ERROR_CODES, parseContract, schemas } from "@spherse/contracts";
import { RpcAppError } from "../host/index.js";
import { defineProjectGroup, method } from "../registry/index.js";
import { readFileContent, walkDir } from "./shared/file-content.js";

const filePathParams = {
  projectId: Type.String(),
  path: Type.String({ minLength: 1 }),
};

export const contentGroup = defineProjectGroup({
  name: "rpc-content",
  inject: ["project"],
  methods: {
    "content.stat": method(
      Type.Object({ ...filePathParams }),
      (ctx) => {
        const project = ctx.project;
        return async (params) => {
          const root = project.rootPath;
          serverAccessPolicy(root).assertRead(params.path);
          const relPath = toProjectRelativePath(root, params.path);
          const node = await project.fsPort.stat(relPath);
          if (!node) throw new RpcAppError(100, "Not found");
          return parseContract(schemas.statResponse, {
            size: node.size,
            mtime: node.mtime,
            isDirectory: node.isDirectory,
          });
        };
      },
    ),
    "content.read": method(
      Type.Object({ ...filePathParams }),
      (ctx) => {
        const project = ctx.project;
        return async (params) => {
          const root = project.rootPath;
          serverAccessPolicy(root).assertRead(params.path);
          const relPath = toProjectRelativePath(root, params.path);
          const node = await project.fsPort.stat(relPath);
          if (!node) {
            throw new RpcAppError(100, "Not found", { code: CONTENT_ERROR_CODES.FILE_NOT_FOUND });
          }
          if (node.isDirectory) throw new RpcAppError(102, "Path is a directory");
          const { content, binary } = await readFileContent(project.fsPort, relPath);
          return parseContract(schemas.contentResponse, { content, path: params.path, binary });
        };
      },
    ),
    "content.list": method(
      Type.Object({ projectId: Type.String(), path: Type.Optional(Type.String()) }),
      (ctx) => {
        const project = ctx.project;
        return async (params) => {
          const relativePath = params.path ?? "";
          const root = project.rootPath;
          serverAccessPolicy(root).assertRead(relativePath);
          const relPath = toProjectRelativePath(root, relativePath);
          const node = await project.fsPort.stat(relPath);
          if (!node) throw new RpcAppError(100, "Not found");
          if (!node.isDirectory) throw new RpcAppError(102, "Path is not a directory");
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
    ),
    "content.save": method(
      Type.Object({ ...filePathParams, content: Type.String() }),
      (ctx) => {
        const project = ctx.project;
        return async (params) => {
          await project.writeFile(params.path, params.content);
          return parseContract(schemas.okResponse, { ok: true });
        };
      },
    ),
    "content.rename": method(
      Type.Object({ projectId: Type.String(), path: Type.String({ minLength: 1 }), to: Type.String({ minLength: 1 }) }),
      (ctx) => {
        const project = ctx.project;
        return async (params) => {
          await project.renamePath(params.path, params.to);
          return parseContract(schemas.okResponse, { ok: true });
        };
      },
    ),
    "content.delete": method(
      Type.Object({ ...filePathParams }),
      (ctx) => {
        const project = ctx.project;
        return async (params) => {
          await project.deletePath(params.path);
          return parseContract(schemas.okResponse, { ok: true });
        };
      },
    ),
    "content.mkdir": method(
      Type.Object({ ...filePathParams }),
      (ctx) => {
        const project = ctx.project;
        return async (params) => {
          await project.createEntry(params.path, "mkdir");
          return parseContract(schemas.okResponse, { ok: true });
        };
      },
    ),
    "content.touch": method(
      Type.Object({ ...filePathParams }),
      (ctx) => {
        const project = ctx.project;
        return async (params) => {
          await project.createEntry(params.path, "touch");
          return parseContract(schemas.okResponse, { ok: true });
        };
      },
    ),
    "content.fileTree": method(
      Type.Object({ projectId: Type.String() }),
      (ctx) => {
        const project = ctx.project;
        return async () => {
          const files: string[] = [];
          await walkDir(project.fsPort, "", files);
          return parseContract(schemas.fileTreeResponse, files);
        };
      },
    ),
  },
});
