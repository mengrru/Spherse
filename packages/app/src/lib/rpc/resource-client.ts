import {
  MAX_BROWSER_FILE_ATTACHMENT_BYTES,
  MAX_FILE_ATTACHMENT_BYTES,
  parseApiResponse,
  schemas,
  type AttachmentUploadResponse,
  type UploadResponse,
} from "@spherse/contracts";
import { createTypedRpcClient, type RpcClient } from "@spherse/rpc";
import { createAuthedFetch } from "../api.js";
import { ResourceError } from "./errors.js";
import { isLocalRuntimeBaseUrl, resolveResourcePath } from "./shared.js";

function encodePathSegments(filePath: string): string {
  return filePath.split("/").map(encodeURIComponent).join("/");
}

async function toResourceError(res: Response, fallbackMessage: string): Promise<ResourceError> {
  const body = (await res.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
  const message = typeof body?.error === "string" ? body.error : fallbackMessage;
  const code = typeof body?.code === "string" ? body.code : undefined;
  return new ResourceError(message, res.status, code);
}

export interface UploadAttachmentMeta {
  readonly kind?: "image" | "file";
  readonly filename?: string;
  readonly width?: number;
  readonly height?: number;
}

export interface ResourceClient {
  readonly baseUrl: string;
  readonly accessToken: string | null;
  readonly maxFileAttachmentBytes: number;
  getPreviewUrl(filePath: string, version?: number): string;
  downloadFile(filePath: string): Promise<Blob>;
  uploadFile(dirPath: string, file: File): Promise<UploadResponse>;
  uploadAttachment(blob: Blob, meta?: UploadAttachmentMeta): Promise<AttachmentUploadResponse>;
  uploadAttachedImage(
    blob: Blob,
    meta?: { width?: number; height?: number },
  ): Promise<AttachmentUploadResponse>;
}

export function createResourceClient(
  baseUrl: string,
  projectId: string,
  accessToken: string | null,
  rpcClient: RpcClient,
  getPreviewTicket?: () => string | null,
): ResourceClient {
  const apiBase = `${baseUrl}/api/projects/${projectId}`;
  const authedFetch = createAuthedFetch(accessToken);
  const typed = createTypedRpcClient(rpcClient);

  async function uploadAttachment(
    blob: Blob,
    meta?: UploadAttachmentMeta,
  ): Promise<AttachmentUploadResponse> {
    const kind = meta?.kind ?? "image";
    const filename =
      meta?.filename ?? (blob instanceof File && blob.name ? blob.name : undefined);
    if (isLocalRuntimeBaseUrl(baseUrl)) {
      return typed.call("attachments.upload", {
        projectId,
        file: blob,
        kind,
        ...(filename !== undefined ? { filename } : {}),
        ...(kind === "image" && meta?.width !== undefined ? { width: meta.width } : {}),
        ...(kind === "image" && meta?.height !== undefined ? { height: meta.height } : {}),
      });
    }
    const form = new FormData();
    form.append("kind", kind);
    if (kind === "image" && meta?.width !== undefined) form.append("width", String(meta.width));
    if (kind === "image" && meta?.height !== undefined) form.append("height", String(meta.height));
    if (filename !== undefined) {
      form.append("file", blob, filename);
    } else {
      form.append("file", blob);
    }
    const res = await authedFetch(`${apiBase}/attachments`, { method: "POST", body: form });
    if (!res.ok) {
      throw await toResourceError(res, "request failed");
    }
    return parseApiResponse(schemas.attachmentUploadResponse, await res.json());
  }

  return {
    baseUrl,
    accessToken,
    maxFileAttachmentBytes: isLocalRuntimeBaseUrl(baseUrl)
      ? MAX_BROWSER_FILE_ATTACHMENT_BYTES
      : MAX_FILE_ATTACHMENT_BYTES,

    getPreviewUrl(filePath: string, version?: number): string {
      const encodedPath = encodePathSegments(filePath);
      const local = isLocalRuntimeBaseUrl(baseUrl);
      let pathMiddle: string;
      if (accessToken && !local) {
        const ticket = getPreviewTicket?.() ?? null;
        if (!ticket) return "";
        pathMiddle = `/preview/__ticket/${encodeURIComponent(ticket)}/${encodedPath}`;
      } else {
        pathMiddle = `/preview/${encodedPath}`;
      }
      const base = resolveResourcePath(baseUrl, `/api/projects/${projectId}${pathMiddle}`);
      return version !== undefined ? `${base}?v=${version}` : base;
    },

    async downloadFile(filePath: string): Promise<Blob> {
      if (isLocalRuntimeBaseUrl(baseUrl)) {
        throw new ResourceError("File download is not supported in browser runtime", 501);
      }
      const res = await authedFetch(`${apiBase}/download/${encodePathSegments(filePath)}`);
      if (!res.ok) {
        throw await toResourceError(res, `HTTP ${res.status}`);
      }
      return res.blob();
    },

    uploadAttachment,

    uploadAttachedImage(blob, meta) {
      return uploadAttachment(blob, { kind: "image", ...meta });
    },

    async uploadFile(dirPath: string, file: File): Promise<UploadResponse> {
      if (isLocalRuntimeBaseUrl(baseUrl)) {
        return typed.call("content.upload", {
          projectId,
          ...(dirPath ? { dirPath } : {}),
          file,
          filename: file.name,
        });
      }
      const form = new FormData();
      form.append("file", file);
      const trimmedDir = dirPath.replace(/^\/+|\/+$/g, "");
      const encodedDir = trimmedDir ? encodePathSegments(trimmedDir) : "";
      const res = await authedFetch(`${apiBase}/upload/${encodedDir}`, {
        method: "POST",
        body: form,
      });
      if (!res.ok) {
        throw await toResourceError(res, "request failed");
      }
      return parseApiResponse(schemas.uploadResponse, await res.json());
    },
  };
}
