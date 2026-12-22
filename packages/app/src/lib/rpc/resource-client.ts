import {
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

export interface ResourceClient {
  readonly baseUrl: string;
  readonly accessToken: string | null;
  getPreviewUrl(filePath: string, version?: number): string;
  downloadFile(filePath: string): Promise<Blob>;
  uploadFile(dirPath: string, file: File): Promise<UploadResponse>;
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

  return {
    baseUrl,
    accessToken,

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
      const res = await authedFetch(`${apiBase}/download/${encodePathSegments(filePath)}`);
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new ResourceError(
          body?.error ?? `HTTP ${res.status}`,
          res.status,
          typeof body?.code === "string" ? body.code : undefined,
        );
      }
      return res.blob();
    },

    async uploadAttachedImage(
      blob: Blob,
      meta?: { width?: number; height?: number },
    ): Promise<AttachmentUploadResponse> {
      if (isLocalRuntimeBaseUrl(baseUrl)) {
        return typed.call("attachments.upload", {
          projectId,
          file: blob,
          ...(meta?.width !== undefined ? { width: meta.width } : {}),
          ...(meta?.height !== undefined ? { height: meta.height } : {}),
        });
      }
      const form = new FormData();
      form.append("file", blob);
      if (meta?.width !== undefined) form.append("width", String(meta.width));
      if (meta?.height !== undefined) form.append("height", String(meta.height));
      const res = await authedFetch(`${apiBase}/attachments`, { method: "POST", body: form });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: "request failed" }));
        throw new ResourceError(
          body.error ?? "request failed",
          res.status,
          typeof body?.code === "string" ? body.code : undefined,
        );
      }
      return parseApiResponse(schemas.attachmentUploadResponse, await res.json());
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
        const body = await res.json().catch(() => ({ error: "request failed" }));
        throw new ResourceError(
          body?.error ?? "request failed",
          res.status,
          typeof body?.code === "string" ? body.code : undefined,
        );
      }
      return parseApiResponse(schemas.uploadResponse, await res.json());
    },
  };
}
