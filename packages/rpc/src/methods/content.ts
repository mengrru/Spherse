import { Type } from "@sinclair/typebox";
import { serverAccessPolicy, toProjectRelativePath, type DataStore } from "@spherse/core";
import { CONTENT_ERROR_CODES, parseContract, schemas } from "@spherse/contracts";
import { RpcAppError, defineRpcMethod, type RpcContext, type RpcMethodEntry } from "../context.js";
import { toDataAppError } from "./shared/errors.js";
import { readFileContent, walkDir } from "./shared/file-content.js";

function dataStoreOf(ctx: RpcContext, projectId: string): DataStore {
  const project = ctx.resolveProject(projectId);
  const store = project.runtime.dataStore;
  if (!store) throw new RpcAppError(102, "data store not available for this project");
  return store;
}

const stat = defineRpcMethod(
  Type.Object({ projectId: Type.String(), path: Type.String({ minLength: 1 }) }),
  async (params, ctx) => {
    const { projectManager } = ctx.resolveProject(params.projectId);
    const root = projectManager.getRootPath();
    serverAccessPolicy(root).assertRead(params.path);
    const relPath = toProjectRelativePath(root, params.path);
    const fsPort = projectManager.getFsPort();
    const node = await fsPort.stat(relPath);
    if (!node) throw new RpcAppError(100, "Not found");
    return parseContract(schemas.statResponse, {
      size: node.size,
      mtime: node.mtime,
      isDirectory: node.isDirectory,
    });
  },
);

const read = defineRpcMethod(
  Type.Object({ projectId: Type.String(), path: Type.String({ minLength: 1 }) }),
  async (params, ctx) => {
    const { projectManager } = ctx.resolveProject(params.projectId);
    const root = projectManager.getRootPath();
    serverAccessPolicy(root).assertRead(params.path);
    const relPath = toProjectRelativePath(root, params.path);
    const fsPort = projectManager.getFsPort();
    const node = await fsPort.stat(relPath);
    if (!node) {
      throw new RpcAppError(100, "Not found", { code: CONTENT_ERROR_CODES.FILE_NOT_FOUND });
    }
    if (node.isDirectory) throw new RpcAppError(102, "Path is a directory");
    const { content, binary } = await readFileContent(fsPort, relPath);
    return parseContract(schemas.contentResponse, { content, path: params.path, binary });
  },
);

const list = defineRpcMethod(
  Type.Object({ projectId: Type.String(), path: Type.Optional(Type.String()) }),
  async (params, ctx) => {
    const relativePath = params.path ?? "";
    const { projectManager } = ctx.resolveProject(params.projectId);
    const root = projectManager.getRootPath();
    serverAccessPolicy(root).assertRead(relativePath);
    const relPath = toProjectRelativePath(root, relativePath);
    const fsPort = projectManager.getFsPort();
    const node = await fsPort.stat(relPath);
    if (!node) throw new RpcAppError(100, "Not found");
    if (!node.isDirectory) throw new RpcAppError(102, "Path is not a directory");
    const entries = await fsPort.readdir(relPath);
    return parseContract(
      schemas.fileEntries,
      entries.map((entry) => ({
        name: entry.name,
        type: entry.isDirectory ? "directory" : "file",
      })),
    );
  },
);

const save = defineRpcMethod(
  Type.Object({
    projectId: Type.String(),
    path: Type.String({ minLength: 1 }),
    content: Type.String(),
  }),
  async (params, ctx) => {
    const { projectManager } = ctx.resolveProject(params.projectId);
    await projectManager.writeFile(params.path, params.content);
    return parseContract(schemas.okResponse, { ok: true });
  },
);

const remove = defineRpcMethod(
  Type.Object({ projectId: Type.String(), path: Type.String({ minLength: 1 }) }),
  async (params, ctx) => {
    const { projectManager } = ctx.resolveProject(params.projectId);
    await projectManager.deletePath(params.path);
    return parseContract(schemas.okResponse, { ok: true });
  },
);

const mkdir = defineRpcMethod(
  Type.Object({ projectId: Type.String(), path: Type.String({ minLength: 1 }) }),
  async (params, ctx) => {
    const { projectManager } = ctx.resolveProject(params.projectId);
    await projectManager.createEntry(params.path, "mkdir");
    return parseContract(schemas.okResponse, { ok: true });
  },
);

const touch = defineRpcMethod(
  Type.Object({ projectId: Type.String(), path: Type.String({ minLength: 1 }) }),
  async (params, ctx) => {
    const { projectManager } = ctx.resolveProject(params.projectId);
    await projectManager.createEntry(params.path, "touch");
    return parseContract(schemas.okResponse, { ok: true });
  },
);

const fileTree = defineRpcMethod(
  Type.Object({ projectId: Type.String() }),
  async (params, ctx) => {
    const { projectManager } = ctx.resolveProject(params.projectId);
    const files: string[] = [];
    await walkDir(projectManager.getFsPort(), "", files);
    return parseContract(schemas.fileTreeResponse, files);
  },
);

const dataRead = defineRpcMethod(
  Type.Object({
    projectId: Type.String(),
    file: Type.String({ minLength: 1 }),
    key: Type.Optional(Type.String({ minLength: 1 })),
    path: Type.Optional(Type.String({ minLength: 1 })),
    offset: Type.Optional(Type.Integer({ minimum: 0 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    ifVersion: Type.Optional(Type.String({ minLength: 8 })),
  }),
  async (params, ctx) => {
    const store = dataStoreOf(ctx, params.projectId);
    try {
      const result = await store.read(params.file, {
        ...(params.key !== undefined ? { key: params.key } : {}),
        ...(params.path !== undefined ? { path: params.path } : {}),
        ...(params.offset !== undefined ? { offset: params.offset } : {}),
        ...(params.limit !== undefined ? { limit: params.limit } : {}),
        ...(params.ifVersion !== undefined ? { ifVersion: params.ifVersion } : {}),
      });
      return parseContract(schemas.dataReadResponse, result);
    } catch (err) {
      throw toDataAppError(err);
    }
  },
);

const dataMutate = defineRpcMethod(
  Type.Object({
    projectId: Type.String(),
    file: Type.String({ minLength: 1 }),
    name: Type.String({ minLength: 1 }),
    args: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    idempotencyKey: Type.Optional(Type.String({ minLength: 1 })),
  }),
  async (params, ctx) => {
    const store = dataStoreOf(ctx, params.projectId);
    try {
      const result = await store.mutate(
        params.file,
        params.name,
        params.args ?? {},
        {
          origin: "sdk",
          ...(params.idempotencyKey !== undefined ? { idempotencyKey: params.idempotencyKey } : {}),
        },
      );
      return parseContract(schemas.dataMutateResponse, result);
    } catch (err) {
      throw toDataAppError(err);
    }
  },
);

const dataRawSet = defineRpcMethod(
  Type.Object({
    projectId: Type.String(),
    file: Type.String({ minLength: 1 }),
    key: Type.String({ minLength: 1 }),
    value: Type.Unknown(),
    ifVersion: Type.Optional(Type.String({ minLength: 8 })),
  }),
  async (params, ctx) => {
    const store = dataStoreOf(ctx, params.projectId);
    try {
      const result = await store.rawSet(params.file, params.key, params.value, {
        ...(params.ifVersion !== undefined ? { ifVersion: params.ifVersion } : {}),
      });
      return parseContract(schemas.dataWriteResponse, result);
    } catch (err) {
      throw toDataAppError(err);
    }
  },
);

const dataRawDelete = defineRpcMethod(
  Type.Object({
    projectId: Type.String(),
    file: Type.String({ minLength: 1 }),
    key: Type.String({ minLength: 1 }),
    ifVersion: Type.Optional(Type.String({ minLength: 8 })),
  }),
  async (params, ctx) => {
    const store = dataStoreOf(ctx, params.projectId);
    try {
      const result = await store.rawDelete(params.file, params.key, {
        ...(params.ifVersion !== undefined ? { ifVersion: params.ifVersion } : {}),
      });
      return parseContract(schemas.dataWriteResponse, result);
    } catch (err) {
      throw toDataAppError(err);
    }
  },
);

const rename = defineRpcMethod(
  Type.Object({
    projectId: Type.String(),
    path: Type.String({ minLength: 1 }),
    to: Type.String({ minLength: 1 }),
  }),
  async (params, ctx) => {
    const { projectManager } = ctx.resolveProject(params.projectId);
    await projectManager.renamePath(params.path, params.to);
    return parseContract(schemas.okResponse, { ok: true });
  },
);

export const contentMethods: Record<string, RpcMethodEntry> = {
  "content.stat": stat,
  "content.read": read,
  "content.list": list,
  "content.save": save,
  "content.rename": rename,
  "content.delete": remove,
  "content.mkdir": mkdir,
  "content.touch": touch,
  "content.fileTree": fileTree,
  "data.read": dataRead,
  "data.mutate": dataMutate,
  "data.rawSet": dataRawSet,
  "data.rawDelete": dataRawDelete,
};
