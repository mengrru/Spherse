import type { ProjectExportMode } from "@spherse/core";
import type { BrowserProjectExportResult } from "../project-export.js";
import type { OpfsPreviewResponse, ReadOpfsPreviewOptions } from "../sandbox/opfs-preview.js";
import type {
  WorkerBinErrorPayload,
  WorkerBinFromWorker,
  WorkerBinToWorker,
} from "../worker/protocol.js";

const DEFAULT_PREVIEW_TIMEOUT_MS = 15_000;
const DEFAULT_EXPORT_TIMEOUT_MS = 60_000;

export interface BinaryEndpointLike {
  postMessage(message: WorkerBinToWorker): void;
}

interface PendingBinaryRequest {
  readonly resolve: (res: WorkerBinFromWorker) => void;
  readonly reject: (err: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export interface WorkerBinaryChannelOptions {
  readonly ensureReady: () => Promise<void>;
  readonly getReadyEndpoint: () => BinaryEndpointLike | null;
  readonly previewTimeoutMs?: number;
  readonly exportTimeoutMs?: number;
}

function toBinaryResponseError(error: WorkerBinErrorPayload | string | undefined): Error {
  if (typeof error === "string") {
    return new Error(error || "worker binary request failed");
  }
  const err = new Error(error?.message || "worker binary request failed");
  if (error?.name) {
    err.name = error.name;
  }
  return err;
}

export class WorkerBinaryChannel {
  private readonly ensureReady: () => Promise<void>;
  private readonly getReadyEndpoint: () => BinaryEndpointLike | null;
  private readonly previewTimeoutMs: number;
  private readonly exportTimeoutMs: number;
  private nextReqId = 0;
  private readonly pending = new Map<number, PendingBinaryRequest>();

  constructor(options: WorkerBinaryChannelOptions) {
    this.ensureReady = options.ensureReady;
    this.getReadyEndpoint = options.getReadyEndpoint;
    this.previewTimeoutMs = options.previewTimeoutMs ?? DEFAULT_PREVIEW_TIMEOUT_MS;
    this.exportTimeoutMs = options.exportTimeoutMs ?? DEFAULT_EXPORT_TIMEOUT_MS;
  }

  handleMessage(msg: WorkerBinFromWorker): void {
    if (typeof msg.id !== "number") return;
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.ok) {
      entry.resolve(msg);
    } else {
      entry.reject(toBinaryResponseError(msg.error));
    }
  }

  rejectAll(err: Error): void {
    if (this.pending.size === 0) return;
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
  }

  private async request(
    build: (id: number) => WorkerBinToWorker,
    timeoutMs: number,
  ): Promise<WorkerBinFromWorker> {
    await this.ensureReady();
    const target = this.getReadyEndpoint();
    if (!target) {
      throw new Error("spherse runtime worker unavailable");
    }
    const id = ++this.nextReqId;
    return new Promise<WorkerBinFromWorker>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        const err = new Error("worker binary request timeout");
        err.name = "TimeoutError";
        reject(err);
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        target.postMessage(build(id));
      } catch (err) {
        if (this.pending.delete(id)) {
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      }
    });
  }

  async readPreviewResource(
    projectId: string,
    relPath: string,
    options?: ReadOpfsPreviewOptions,
  ): Promise<OpfsPreviewResponse> {
    const res = await this.request(
      (id) => ({
        ch: "bin",
        id,
        op: "preview",
        projectId,
        relPath,
        ...(options !== undefined ? { options } : {}),
      }),
      this.previewTimeoutMs,
    );
    if (!res.ok || !("preview" in res)) {
      throw new Error("worker preview response missing payload");
    }
    return res.preview;
  }

  async exportProjectZip(
    projectId: string,
    mode?: ProjectExportMode,
  ): Promise<BrowserProjectExportResult> {
    const res = await this.request(
      (id) => ({
        ch: "bin",
        id,
        op: "export-zip",
        projectId,
        ...(mode !== undefined ? { mode } : {}),
      }),
      this.exportTimeoutMs,
    );
    if (!res.ok || !("zip" in res)) {
      throw new Error("worker export response missing payload");
    }
    if (
      typeof res.zip.filename !== "string" ||
      res.zip.filename.trim().length === 0 ||
      !(res.zip.body instanceof ArrayBuffer) ||
      res.zip.body.byteLength < 22
    ) {
      throw new Error("worker export response contained invalid ZIP archive");
    }
    return {
      filename: res.zip.filename,
      blob: new Blob([res.zip.body], { type: "application/zip" }),
    };
  }
}
