import { Type, type Static } from "@sinclair/typebox";
import { parseContract } from "./common.js";

const cloudSpaceRole = Type.Union([
  Type.Literal("owner"),
  Type.Literal("editor"),
  Type.Literal("viewer"),
]);

const cloudSpaceSummary = Type.Object({
  id: Type.String({ minLength: 1 }),
  name: Type.String({ minLength: 1 }),
  role: cloudSpaceRole,
  headRevision: Type.Integer({ minimum: 0 }),
  storageBytes: Type.Integer({ minimum: 0 }),
  activeFileCount: Type.Integer({ minimum: 0 }),
  createdAt: Type.String({ minLength: 1 }),
  updatedAt: Type.String({ minLength: 1 }),
});

const cloudSyncQuota = Type.Object({
  usedBytes: Type.Integer({ minimum: 0 }),
  maxUserBytes: Type.Integer({ minimum: 1 }),
  maxSpaceBytes: Type.Integer({ minimum: 1 }),
  maxFileBytes: Type.Integer({ minimum: 1 }),
  spaceCount: Type.Integer({ minimum: 0 }),
  maxSpacesPerUser: Type.Integer({ minimum: 1 }),
});

const cloudListSpacesResponse = Type.Object({
  spaces: Type.Array(cloudSpaceSummary),
  quota: cloudSyncQuota,
});

const cloudCreateSpaceRequest = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 256 }),
});

const cloudCreateSpaceResponse = Type.Object({
  space: cloudSpaceSummary,
});

const cloudGetSpaceResponse = Type.Object({
  space: cloudSpaceSummary,
  quota: cloudSyncQuota,
});

const cloudFileEntry = Type.Object({
  path: Type.String({ minLength: 1 }),
  deleted: Type.Boolean(),
  sha256: Type.Optional(Type.String({ minLength: 64, maxLength: 64 })),
  sizeBytes: Type.Integer({ minimum: 0 }),
  revision: Type.Integer({ minimum: 1 }),
  updatedBy: Type.String({ minLength: 1 }),
  updatedAt: Type.String({ minLength: 1 }),
});

const cloudSpaceChangesResponse = Type.Object({
  headRevision: Type.Integer({ minimum: 0 }),
  role: cloudSpaceRole,
  resetRequired: Type.Boolean(),
  entries: Type.Array(cloudFileEntry),
  hasMore: Type.Boolean(),
  nextCursor: Type.Optional(Type.String({ minLength: 1 })),
});

const cloudPresignUploadItem = Type.Object({
  sha256: Type.String({ minLength: 64, maxLength: 64 }),
  sizeBytes: Type.Integer({ minimum: 1 }),
});

const cloudPresignUploadRequest = Type.Object({
  blobs: Type.Array(cloudPresignUploadItem, { minItems: 1, maxItems: 50 }),
});

const cloudPresignUploadEntry = Type.Union([
  Type.Object({
    sha256: Type.String({ minLength: 64, maxLength: 64 }),
    status: Type.Literal("exists"),
  }),
  Type.Object({
    sha256: Type.String({ minLength: 64, maxLength: 64 }),
    status: Type.Literal("upload"),
    uploadUrl: Type.String({ minLength: 1 }),
    method: Type.Literal("PUT"),
    headers: Type.Record(Type.String(), Type.String()),
    expiresAt: Type.String({ minLength: 1 }),
  }),
]);

const cloudPresignUploadResponse = Type.Object({
  results: Type.Array(cloudPresignUploadEntry),
});

const cloudPresignDownloadRequest = Type.Object({
  sha256s: Type.Array(Type.String({ minLength: 64, maxLength: 64 }), {
    minItems: 1,
    maxItems: 50,
  }),
});

const cloudPresignDownloadEntry = Type.Object({
  downloadUrl: Type.String({ minLength: 1 }),
  sizeBytes: Type.Integer({ minimum: 1 }),
  expiresAt: Type.String({ minLength: 1 }),
});

const cloudPresignDownloadResponse = Type.Object({
  urls: Type.Record(Type.String(), cloudPresignDownloadEntry),
});

const cloudCommitOp = Type.Union([
  Type.Object({
    op: Type.Literal("upsert"),
    path: Type.String({ minLength: 1 }),
    sha256: Type.String({ minLength: 64, maxLength: 64 }),
    sizeBytes: Type.Integer({ minimum: 0 }),
    expectedRevision: Type.Optional(Type.Integer({ minimum: 0 })),
  }),
  Type.Object({
    op: Type.Literal("delete"),
    path: Type.String({ minLength: 1 }),
    expectedRevision: Type.Optional(Type.Integer({ minimum: 0 })),
  }),
]);

const cloudCommitRequest = Type.Object({
  baseRevision: Type.Integer({ minimum: 0 }),
  idempotencyKey: Type.String({ minLength: 1, maxLength: 128 }),
  deviceId: Type.String({ minLength: 1, maxLength: 128 }),
  spaceName: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  ops: Type.Array(cloudCommitOp, { minItems: 1, maxItems: 200 }),
});

const cloudCommitResponse = Type.Object({
  revision: Type.Integer({ minimum: 1 }),
  headRevision: Type.Integer({ minimum: 1 }),
  storageBytes: Type.Integer({ minimum: 0 }),
  idempotentReplay: Type.Boolean(),
});

const cloudRevisionConflictResponse = Type.Object({
  error: Type.Object({
    code: Type.Literal("revision_conflict"),
    message: Type.String(),
  }),
  headRevision: Type.Integer({ minimum: 0 }),
  conflicts: Type.Optional(Type.Array(Type.String())),
});

export const schemas = {
  cloudSpaceRole,
  cloudSpaceSummary,
  cloudSyncQuota,
  cloudListSpacesResponse,
  cloudCreateSpaceRequest,
  cloudCreateSpaceResponse,
  cloudGetSpaceResponse,
  cloudFileEntry,
  cloudSpaceChangesResponse,
  cloudPresignUploadItem,
  cloudPresignUploadRequest,
  cloudPresignUploadEntry,
  cloudPresignUploadResponse,
  cloudPresignDownloadRequest,
  cloudPresignDownloadEntry,
  cloudPresignDownloadResponse,
  cloudCommitOp,
  cloudCommitRequest,
  cloudCommitResponse,
  cloudRevisionConflictResponse,
} as const;

export type CloudSpaceRole = Static<typeof cloudSpaceRole>;
export type CloudSpaceSummary = Static<typeof cloudSpaceSummary>;
export type CloudSyncQuota = Static<typeof cloudSyncQuota>;
export type CloudListSpacesResponse = Static<typeof cloudListSpacesResponse>;
export type CloudCreateSpaceRequest = Static<typeof cloudCreateSpaceRequest>;
export type CloudCreateSpaceResponse = Static<typeof cloudCreateSpaceResponse>;
export type CloudGetSpaceResponse = Static<typeof cloudGetSpaceResponse>;
export type CloudFileEntry = Static<typeof cloudFileEntry>;
export type CloudSpaceChangesResponse = Static<typeof cloudSpaceChangesResponse>;
export type CloudPresignUploadItem = Static<typeof cloudPresignUploadItem>;
export type CloudPresignUploadRequest = Static<typeof cloudPresignUploadRequest>;
export type CloudPresignUploadEntry = Static<typeof cloudPresignUploadEntry>;
export type CloudPresignUploadResponse = Static<typeof cloudPresignUploadResponse>;
export type CloudPresignDownloadRequest = Static<typeof cloudPresignDownloadRequest>;
export type CloudPresignDownloadEntry = Static<typeof cloudPresignDownloadEntry>;
export type CloudPresignDownloadResponse = Static<typeof cloudPresignDownloadResponse>;
export type CloudCommitOp = Static<typeof cloudCommitOp>;
export type CloudCommitRequest = Static<typeof cloudCommitRequest>;
export type CloudCommitResponse = Static<typeof cloudCommitResponse>;
export type CloudRevisionConflictResponse = Static<typeof cloudRevisionConflictResponse>;

export function parseCloudListSpacesResponse(payload: unknown): CloudListSpacesResponse {
  return parseContract(cloudListSpacesResponse, payload);
}

export function parseCloudCreateSpaceResponse(payload: unknown): CloudCreateSpaceResponse {
  return parseContract(cloudCreateSpaceResponse, payload);
}

export function parseCloudGetSpaceResponse(payload: unknown): CloudGetSpaceResponse {
  return parseContract(cloudGetSpaceResponse, payload);
}

export function parseCloudSpaceChangesResponse(payload: unknown): CloudSpaceChangesResponse {
  return parseContract(cloudSpaceChangesResponse, payload);
}

export function parseCloudPresignUploadResponse(payload: unknown): CloudPresignUploadResponse {
  return parseContract(cloudPresignUploadResponse, payload);
}

export function parseCloudPresignDownloadResponse(payload: unknown): CloudPresignDownloadResponse {
  return parseContract(cloudPresignDownloadResponse, payload);
}

export function parseCloudCommitResponse(payload: unknown): CloudCommitResponse {
  return parseContract(cloudCommitResponse, payload);
}

export function parseCloudRevisionConflictResponse(
  payload: unknown,
): CloudRevisionConflictResponse {
  return parseContract(cloudRevisionConflictResponse, payload);
}
