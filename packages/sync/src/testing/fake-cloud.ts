import type {
  CloudCommitRequest,
  CloudCommitResponse,
  CloudCreateSpaceResponse,
  CloudFileEntry,
  CloudGetSpaceResponse,
  CloudListSpacesResponse,
  CloudPresignDownloadResponse,
  CloudPresignUploadItem,
  CloudPresignUploadResponse,
  CloudSpaceChangesResponse,
  CloudSpaceRole,
  CloudSpaceSummary,
  CloudSyncQuota,
} from "@spherse/contracts";
import { CloudSyncHttpError, type CloudSyncClient } from "../cloud-client.js";
import { randomId, sha256Hex } from "../hash.js";
import { classifySyncPath } from "../path.js";
import { DEFAULT_MAX_FILE_BYTES, EMPTY_FILE_SHA256 } from "../types.js";

interface StoredSpace {
  id: string;
  name: string;
  role: CloudSpaceRole;
  headRevision: number;
  minIncrementalRevision: number;
  deleted: boolean;
  forbidden: boolean;
  createdAt: string;
  updatedAt: string;
  files: Map<string, CloudFileEntry>;
  blobs: Map<string, { state: "pending" | "ready"; sizeBytes: number; bytes?: Uint8Array }>;
  idempotency: Map<string, { revision: number; requestHash: string }>;
}

export interface FakeCloudSyncServerOptions {
  pageSize?: number;
  maxFileBytes?: number;
  userId?: string;
}

export class FakeCloudSyncServer {
  readonly spaces = new Map<string, StoredSpace>();
  private readonly pageSize: number;
  private readonly maxFileBytes: number;
  private readonly userId: string;
  private readonly urlToBlob = new Map<
    string,
    { spaceId: string; sha256: string; sizeBytes: number }
  >();
  private failNextCommitAfterApply = false;

  constructor(options: FakeCloudSyncServerOptions = {}) {
    this.pageSize = options.pageSize ?? 200;
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.userId = options.userId ?? "22222222-2222-4222-8222-222222222222";
  }

  setFailNextCommitAfterApply(flag: boolean): void {
    this.failNextCommitAfterApply = flag;
  }

  setSpaceRole(spaceId: string, role: CloudSpaceRole): void {
    const sp = this.spaces.get(spaceId);
    if (sp) sp.role = role;
  }

  setSpaceForbidden(spaceId: string, forbidden: boolean): void {
    const sp = this.spaces.get(spaceId);
    if (sp) sp.forbidden = forbidden;
  }

  setMinIncrementalRevision(spaceId: string, rev: number): void {
    const sp = this.spaces.get(spaceId);
    if (sp) sp.minIncrementalRevision = rev;
  }

  createClient(): CloudSyncClient {
    return {
      listSpaces: async () => this.listSpaces(),
      createSpace: async (name) => this.createSpace(name),
      getSpace: async (spaceId) => this.getSpace(spaceId),
      deleteSpace: async (spaceId) => this.deleteSpace(spaceId),
      getChanges: async (spaceId, params) => this.getChanges(spaceId, params),
      presignUpload: async (spaceId, blobs) => this.presignUpload(spaceId, blobs),
      presignDownload: async (spaceId, sha256s) => this.presignDownload(spaceId, sha256s),
      commit: async (spaceId, req) => this.commit(spaceId, req),
      uploadBlob: async (uploadUrl, _headers, bytes) => this.uploadBlob(uploadUrl, bytes),
      downloadBlob: async (downloadUrl, expectedSha) => this.downloadBlob(downloadUrl, expectedSha),
    };
  }

  private requireSpace(spaceId: string): StoredSpace {
    const sp = this.spaces.get(spaceId);
    if (!sp || sp.deleted) {
      throw new CloudSyncHttpError(404, "space_not_found", "Space not found");
    }
    if (sp.forbidden) {
      throw new CloudSyncHttpError(403, "forbidden", "Forbidden");
    }
    return sp;
  }

  private summaryOf(sp: StoredSpace): CloudSpaceSummary {
    let storageBytes = 0;
    let activeFileCount = 0;
    for (const f of sp.files.values()) {
      if (!f.deleted) {
        storageBytes += f.sizeBytes;
        activeFileCount += 1;
      }
    }
    return {
      id: sp.id,
      name: sp.name,
      role: sp.role,
      headRevision: sp.headRevision,
      storageBytes,
      activeFileCount,
      createdAt: sp.createdAt,
      updatedAt: sp.updatedAt,
    };
  }

  private quotaOf(): CloudSyncQuota {
    let usedBytes = 0;
    let spaceCount = 0;
    for (const sp of this.spaces.values()) {
      if (sp.deleted) continue;
      spaceCount += 1;
      usedBytes += this.summaryOf(sp).storageBytes;
    }
    return {
      usedBytes,
      maxUserBytes: 1_073_741_824,
      maxSpaceBytes: 524_288_000,
      maxFileBytes: this.maxFileBytes,
      spaceCount,
      maxSpacesPerUser: 20,
    };
  }

  private listSpaces(): CloudListSpacesResponse {
    const spaces = [...this.spaces.values()]
      .filter((sp) => !sp.deleted && !sp.forbidden)
      .map((sp) => this.summaryOf(sp));
    return { spaces, quota: this.quotaOf() };
  }

  private createSpace(name: string): CloudCreateSpaceResponse {
    const now = new Date().toISOString();
    const sp: StoredSpace = {
      id: randomId(),
      name,
      role: "owner",
      headRevision: 0,
      minIncrementalRevision: 0,
      deleted: false,
      forbidden: false,
      createdAt: now,
      updatedAt: now,
      files: new Map(),
      blobs: new Map(),
      idempotency: new Map(),
    };
    this.spaces.set(sp.id, sp);
    return { space: this.summaryOf(sp) };
  }

  private getSpace(spaceId: string): CloudGetSpaceResponse {
    const sp = this.requireSpace(spaceId);
    return { space: this.summaryOf(sp), quota: this.quotaOf() };
  }

  private deleteSpace(spaceId: string): void {
    const sp = this.requireSpace(spaceId);
    if (sp.role !== "owner") {
      throw new CloudSyncHttpError(403, "forbidden", "Owner role required");
    }
    sp.deleted = true;
  }

  private getChanges(
    spaceId: string,
    params: { since: number; limit?: number; cursor?: string },
  ): CloudSpaceChangesResponse {
    const sp = this.requireSpace(spaceId);
    const resetRequired = params.since < sp.minIncrementalRevision;
    const all = [...sp.files.values()]
      .filter((f) => (resetRequired ? !f.deleted : f.revision > params.since))
      .sort((a, b) => a.revision - b.revision || a.path.localeCompare(b.path));

    let startIdx = 0;
    if (params.cursor) {
      const idx = Number.parseInt(params.cursor, 10);
      if (Number.isFinite(idx) && idx >= 0) startIdx = idx;
    }
    const limit = Math.min(params.limit ?? this.pageSize, this.pageSize);
    const slice = all.slice(startIdx, startIdx + limit);
    const hasMore = startIdx + limit < all.length;

    return {
      headRevision: sp.headRevision,
      role: sp.role,
      resetRequired,
      entries: slice.map((e) => ({ ...e })),
      hasMore,
      ...(hasMore ? { nextCursor: String(startIdx + limit) } : {}),
    };
  }

  private presignUpload(
    spaceId: string,
    blobs: CloudPresignUploadItem[],
  ): CloudPresignUploadResponse {
    const sp = this.requireSpace(spaceId);
    if (sp.role === "viewer") {
      throw new CloudSyncHttpError(403, "forbidden", "Read-only member");
    }
    const results: CloudPresignUploadResponse["results"] = [];
    for (const item of blobs) {
      if (item.sizeBytes > this.maxFileBytes) {
        throw new CloudSyncHttpError(413, "file_too_large", "File too large");
      }
      const existing = sp.blobs.get(item.sha256);
      if (existing && existing.state === "ready") {
        if (existing.sizeBytes !== item.sizeBytes) {
          throw new CloudSyncHttpError(409, "blob_size_mismatch", "Size mismatch");
        }
        results.push({ sha256: item.sha256, status: "exists" });
        continue;
      }
      sp.blobs.set(item.sha256, { state: "pending", sizeBytes: item.sizeBytes });
      const uploadUrl = `fake-r2://put/${spaceId}/${item.sha256}/${randomId()}`;
      this.urlToBlob.set(uploadUrl, {
        spaceId,
        sha256: item.sha256,
        sizeBytes: item.sizeBytes,
      });
      results.push({
        sha256: item.sha256,
        status: "upload",
        uploadUrl,
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          "x-amz-checksum-sha256": item.sha256,
        },
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      });
    }
    return { results };
  }

  private presignDownload(spaceId: string, sha256s: string[]): CloudPresignDownloadResponse {
    const sp = this.requireSpace(spaceId);
    const urls: CloudPresignDownloadResponse["urls"] = {};
    for (const sha of sha256s) {
      const rec = sp.blobs.get(sha);
      if (!rec || rec.state !== "ready" || !rec.bytes) {
        throw new CloudSyncHttpError(404, "blob_not_found", `Blob ${sha} not found`);
      }
      const downloadUrl = `fake-r2://get/${spaceId}/${sha}/${randomId()}`;
      this.urlToBlob.set(downloadUrl, { spaceId, sha256: sha, sizeBytes: rec.sizeBytes });
      urls[sha] = {
        downloadUrl,
        sizeBytes: rec.sizeBytes,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      };
    }
    return { urls };
  }

  private async uploadBlob(uploadUrl: string, bytes: Uint8Array): Promise<void> {
    const target = this.urlToBlob.get(uploadUrl);
    if (!target) {
      throw new CloudSyncHttpError(404, "blob_upload_failed", "Unknown upload URL");
    }
    const sp = this.requireSpace(target.spaceId);
    const actualSha = await sha256Hex(bytes);
    if (actualSha !== target.sha256 || bytes.byteLength !== target.sizeBytes) {
      throw new CloudSyncHttpError(400, "bad_digest", "Checksum or length mismatch");
    }
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    sp.blobs.set(target.sha256, {
      state: "pending",
      sizeBytes: bytes.byteLength,
      bytes: copy,
    });
  }

  private async downloadBlob(downloadUrl: string, expectedSha: string): Promise<Uint8Array> {
    const target = this.urlToBlob.get(downloadUrl);
    if (!target) {
      throw new CloudSyncHttpError(404, "blob_download_failed", "Unknown download URL");
    }
    const sp = this.requireSpace(target.spaceId);
    const rec = sp.blobs.get(target.sha256);
    if (!rec || !rec.bytes) {
      throw new CloudSyncHttpError(404, "blob_not_found", "Missing blob bytes");
    }
    const actualSha = await sha256Hex(rec.bytes);
    if (actualSha !== expectedSha) {
      throw new CloudSyncHttpError(502, "blob_checksum_mismatch", "Checksum mismatch");
    }
    const copy = new Uint8Array(rec.bytes.byteLength);
    copy.set(rec.bytes);
    return copy;
  }

  private commit(spaceId: string, req: CloudCommitRequest): CloudCommitResponse {
    const sp = this.requireSpace(spaceId);
    if (sp.role === "viewer") {
      throw new CloudSyncHttpError(403, "forbidden", "Read-only member");
    }

    const reqHash = JSON.stringify({
      baseRevision: req.baseRevision,
      spaceName: req.spaceName,
      ops: [...req.ops].sort((a, b) => a.path.localeCompare(b.path)),
    });
    const idem = sp.idempotency.get(req.idempotencyKey);
    if (idem) {
      if (idem.requestHash !== reqHash) {
        throw new CloudSyncHttpError(409, "idempotency_key_conflict", "Idempotency mismatch");
      }
      return {
        revision: idem.revision,
        headRevision: sp.headRevision,
        storageBytes: this.summaryOf(sp).storageBytes,
        idempotentReplay: true,
      };
    }

    if (req.baseRevision !== sp.headRevision) {
      throw new CloudSyncHttpError(409, "revision_conflict", "Revision conflict", {
        headRevision: sp.headRevision,
      });
    }

    const deletes = req.ops.filter((o) => o.op === "delete");
    const upserts = req.ops.filter((o) => o.op === "upsert");
    for (const op of req.ops) {
      if (classifySyncPath(op.path) !== "sync") {
        throw new CloudSyncHttpError(400, "invalid_path", `Invalid path ${op.path}`);
      }
    }

    for (const op of upserts) {
      if (op.sizeBytes > 0) {
        const blob = sp.blobs.get(op.sha256);
        if (!blob || !blob.bytes || blob.sizeBytes !== op.sizeBytes) {
          throw new CloudSyncHttpError(409, "blob_not_uploaded", `Missing blob ${op.sha256}`);
        }
      }
    }

    const nextRev = sp.headRevision + 1;
    const now = new Date().toISOString();

    for (const op of deletes) {
      const prev = sp.files.get(op.path);
      if (!prev || prev.deleted) continue;
      sp.files.set(op.path, {
        path: op.path,
        deleted: true,
        sizeBytes: 0,
        revision: nextRev,
        updatedBy: this.userId,
        updatedAt: now,
      });
    }

    for (const op of upserts) {
      const lower = op.path.toLowerCase();
      for (const existing of sp.files.values()) {
        if (existing.deleted) continue;
        const exLower = existing.path.toLowerCase();
        if (exLower === lower && existing.path !== op.path) {
          throw new CloudSyncHttpError(409, "path_case_conflict", "Case conflict");
        }
        if (exLower.startsWith(`${lower}/`) || lower.startsWith(`${exLower}/`)) {
          throw new CloudSyncHttpError(409, "path_prefix_conflict", "Prefix conflict");
        }
      }
      if (op.sizeBytes > 0) {
        const blob = sp.blobs.get(op.sha256)!;
        blob.state = "ready";
      }
      sp.files.set(op.path, {
        path: op.path,
        deleted: false,
        sha256: op.sizeBytes === 0 ? EMPTY_FILE_SHA256 : op.sha256,
        sizeBytes: op.sizeBytes,
        revision: nextRev,
        updatedBy: this.userId,
        updatedAt: now,
      });
    }

    sp.headRevision = nextRev;
    if (req.spaceName) {
      sp.name = req.spaceName;
    }
    sp.updatedAt = now;
    sp.idempotency.set(req.idempotencyKey, { revision: nextRev, requestHash: reqHash });

    if (this.failNextCommitAfterApply) {
      this.failNextCommitAfterApply = false;
      throw new CloudSyncHttpError(502, "network_lost", "Simulated lost commit response");
    }

    return {
      revision: nextRev,
      headRevision: nextRev,
      storageBytes: this.summaryOf(sp).storageBytes,
      idempotentReplay: false,
    };
  }
}
