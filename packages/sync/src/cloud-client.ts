import {
  parseCloudCommitResponse,
  parseCloudCreateSpaceResponse,
  parseCloudGetSpaceResponse,
  parseCloudListSpacesResponse,
  parseCloudPresignDownloadResponse,
  parseCloudPresignUploadResponse,
  parseCloudRevisionConflictResponse,
  parseCloudSpaceChangesResponse,
  type CloudCommitRequest,
  type CloudCommitResponse,
  type CloudCreateSpaceResponse,
  type CloudGetSpaceResponse,
  type CloudListSpacesResponse,
  type CloudPresignDownloadResponse,
  type CloudPresignUploadItem,
  type CloudPresignUploadResponse,
  type CloudSpaceChangesResponse,
} from "@spherse/contracts";
import { sha256Hex } from "./hash.js";

const DEFAULT_API_TIMEOUT_MS = 20_000;
const DEFAULT_COMMIT_TIMEOUT_MS = 60_000;
const DEFAULT_BLOB_TIMEOUT_MS = 60_000;

export class CloudSyncHttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headRevision?: number;
  readonly conflicts?: string[];

  constructor(
    status: number,
    code: string,
    message: string,
    extra?: { headRevision?: number; conflicts?: string[] },
  ) {
    super(message);
    this.name = "CloudSyncHttpError";
    this.status = status;
    this.code = code;
    this.headRevision = extra?.headRevision;
    this.conflicts = extra?.conflicts;
  }
}

export interface CloudSyncClient {
  listSpaces(signal?: AbortSignal): Promise<CloudListSpacesResponse>;
  createSpace(name: string, signal?: AbortSignal): Promise<CloudCreateSpaceResponse>;
  getSpace(spaceId: string, signal?: AbortSignal): Promise<CloudGetSpaceResponse>;
  deleteSpace(spaceId: string, signal?: AbortSignal): Promise<void>;
  getChanges(
    spaceId: string,
    params: { since: number; limit?: number; cursor?: string },
    signal?: AbortSignal,
  ): Promise<CloudSpaceChangesResponse>;
  presignUpload(
    spaceId: string,
    blobs: CloudPresignUploadItem[],
    signal?: AbortSignal,
  ): Promise<CloudPresignUploadResponse>;
  presignDownload(
    spaceId: string,
    sha256s: string[],
    signal?: AbortSignal,
  ): Promise<CloudPresignDownloadResponse>;
  commit(
    spaceId: string,
    req: CloudCommitRequest,
    signal?: AbortSignal,
  ): Promise<CloudCommitResponse>;
  uploadBlob(
    uploadUrl: string,
    headers: Record<string, string>,
    bytes: Uint8Array,
    signal?: AbortSignal,
  ): Promise<void>;
  downloadBlob(
    downloadUrl: string,
    expectedSha256: string,
    signal?: AbortSignal,
  ): Promise<Uint8Array>;
}

export interface HttpCloudSyncClientOptions {
  apiBaseUrl: string;
  credentials?: RequestCredentials;
  clientHeader?: string;
  getAuthHeaders?: () => Promise<Record<string, string>> | Record<string, string>;
  fetchImpl?: typeof fetch;
  apiTimeoutMs?: number;
  commitTimeoutMs?: number;
  blobTimeoutMs?: number;
}

function createTimedSignal(
  timeoutMs: number,
  outer?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onOuterAbort = (): void => {
    controller.abort(outer?.reason);
  };
  if (outer) {
    if (outer.aborted) {
      controller.abort(outer.reason);
    } else {
      outer.addEventListener("abort", onOuterAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(new Error("request timeout")), timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (outer) {
        outer.removeEventListener("abort", onOuterAbort);
      }
    },
  };
}

async function parseErrorResponse(res: Response): Promise<CloudSyncHttpError> {
  let raw: unknown = null;
  try {
    raw = await res.json();
  } catch {
    return new CloudSyncHttpError(res.status, "http_error", `HTTP ${res.status}`);
  }
  if (res.status === 409) {
    try {
      const conflict = parseCloudRevisionConflictResponse(raw);
      return new CloudSyncHttpError(409, conflict.error.code, conflict.error.message, {
        headRevision: conflict.headRevision,
        conflicts: conflict.conflicts,
      });
    } catch {
      void 0;
    }
  }
  if (raw && typeof raw === "object" && "error" in raw) {
    const errObj = (raw as { error?: unknown }).error;
    if (errObj && typeof errObj === "object") {
      const code =
        typeof (errObj as { code?: unknown }).code === "string"
          ? (errObj as { code: string }).code
          : "http_error";
      const message =
        typeof (errObj as { message?: unknown }).message === "string"
          ? (errObj as { message: string }).message
          : `HTTP ${res.status}`;
      return new CloudSyncHttpError(res.status, code, message);
    }
  }
  return new CloudSyncHttpError(res.status, "http_error", `HTTP ${res.status}`);
}

export function createHttpCloudSyncClient(
  options: HttpCloudSyncClientOptions,
): CloudSyncClient {
  const apiBase = options.apiBaseUrl.trim().replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const credentials = options.credentials ?? "include";
  const clientHeader = options.clientHeader ?? "browser";
  const apiTimeoutMs = options.apiTimeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const commitTimeoutMs = options.commitTimeoutMs ?? DEFAULT_COMMIT_TIMEOUT_MS;
  const blobTimeoutMs = options.blobTimeoutMs ?? DEFAULT_BLOB_TIMEOUT_MS;

  const requestJson = async (
    method: string,
    path: string,
    body?: unknown,
    outerSignal?: AbortSignal,
    timeoutMs: number = apiTimeoutMs,
  ): Promise<unknown> => {
    const { signal, cleanup } = createTimedSignal(timeoutMs, outerSignal);
    try {
      const extraHeaders = options.getAuthHeaders ? await options.getAuthHeaders() : {};
      const headers: Record<string, string> = {
        Accept: "application/json",
        ...extraHeaders,
      };
      if (method !== "GET" && method !== "HEAD" && clientHeader) {
        headers["X-Spherse-Client"] = clientHeader;
      }
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
      }
      const res = await fetchImpl(`${apiBase}${path}`, {
        method,
        credentials,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal,
      });
      if (!res.ok) {
        throw await parseErrorResponse(res);
      }
      if (res.status === 204) {
        return undefined;
      }
      return await res.json();
    } finally {
      cleanup();
    }
  };

  return {
    async listSpaces(signal) {
      return parseCloudListSpacesResponse(await requestJson("GET", "/v1/spaces", undefined, signal));
    },
    async createSpace(name, signal) {
      return parseCloudCreateSpaceResponse(
        await requestJson("POST", "/v1/spaces", { name }, signal),
      );
    },
    async getSpace(spaceId, signal) {
      return parseCloudGetSpaceResponse(
        await requestJson("GET", `/v1/spaces/${encodeURIComponent(spaceId)}`, undefined, signal),
      );
    },
    async deleteSpace(spaceId, signal) {
      await requestJson("DELETE", `/v1/spaces/${encodeURIComponent(spaceId)}`, undefined, signal);
    },
    async getChanges(spaceId, params, signal) {
      const q = new URLSearchParams();
      q.set("since", String(params.since));
      if (params.limit !== undefined) q.set("limit", String(params.limit));
      if (params.cursor) q.set("cursor", params.cursor);
      return parseCloudSpaceChangesResponse(
        await requestJson(
          "GET",
          `/v1/spaces/${encodeURIComponent(spaceId)}/changes?${q.toString()}`,
          undefined,
          signal,
        ),
      );
    },
    async presignUpload(spaceId, blobs, signal) {
      return parseCloudPresignUploadResponse(
        await requestJson(
          "POST",
          `/v1/spaces/${encodeURIComponent(spaceId)}/blobs/presign-upload`,
          { blobs },
          signal,
        ),
      );
    },
    async presignDownload(spaceId, sha256s, signal) {
      return parseCloudPresignDownloadResponse(
        await requestJson(
          "POST",
          `/v1/spaces/${encodeURIComponent(spaceId)}/blobs/presign-download`,
          { sha256s },
          signal,
        ),
      );
    },
    async commit(spaceId, req, signal) {
      return parseCloudCommitResponse(
        await requestJson(
          "POST",
          `/v1/spaces/${encodeURIComponent(spaceId)}/commits`,
          req,
          signal,
          commitTimeoutMs,
        ),
      );
    },
    async uploadBlob(uploadUrl, headers, bytes, outerSignal) {
      const { signal, cleanup } = createTimedSignal(blobTimeoutMs, outerSignal);
      try {
        const sanitizedHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(headers)) {
          if (k.toLowerCase() === "content-length") continue;
          sanitizedHeaders[k] = v;
        }
        const body = new Uint8Array(bytes.byteLength);
        body.set(bytes);
        const res = await fetchImpl(uploadUrl, {
          method: "PUT",
          headers: sanitizedHeaders,
          body,
          signal,
        });
        if (!res.ok) {
          throw new CloudSyncHttpError(
            res.status,
            "blob_upload_failed",
            `Blob upload failed with HTTP ${res.status}`,
          );
        }
      } finally {
        cleanup();
      }
    },
    async downloadBlob(downloadUrl, expectedSha256, outerSignal) {
      const { signal, cleanup } = createTimedSignal(blobTimeoutMs, outerSignal);
      try {
        const res = await fetchImpl(downloadUrl, { method: "GET", signal });
        if (!res.ok) {
          throw new CloudSyncHttpError(
            res.status,
            "blob_download_failed",
            `Blob download failed with HTTP ${res.status}`,
          );
        }
        const buf = await res.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const actualSha = await sha256Hex(bytes);
        if (actualSha !== expectedSha256.toLowerCase()) {
          throw new CloudSyncHttpError(
            502,
            "blob_checksum_mismatch",
            `Downloaded blob checksum mismatch: expected ${expectedSha256}, got ${actualSha}`,
          );
        }
        return bytes;
      } finally {
        cleanup();
      }
    },
  };
}
