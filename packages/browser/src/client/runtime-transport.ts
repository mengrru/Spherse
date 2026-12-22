import type { ProjectExportMode } from "@spherse/core";
import type { RpcClientFrame, RpcServerFrame } from "@spherse/contracts";
import type { RpcCloseInfo, RpcTransport } from "@spherse/rpc";
import type { BrowserProjectExportResult } from "../project-export.js";
import type { OpfsPreviewResponse, ReadOpfsPreviewOptions } from "../sandbox/opfs-preview.js";
import { WorkerBinaryChannel } from "./worker-binary-channel.js";
import { WorkerLifecycle, type WorkerPhase } from "./worker-lifecycle.js";

export type { WorkerPhase } from "./worker-lifecycle.js";

export interface RuntimeWorkerOptions {
  readonly probeTimeoutMs?: number;
  readonly previewTimeoutMs?: number;
  readonly exportTimeoutMs?: number;
}

export class RuntimeWorker {
  private readonly lifecycle: WorkerLifecycle;
  private readonly binary: WorkerBinaryChannel;

  constructor(options: RuntimeWorkerOptions = {}) {
    let binaryRef: WorkerBinaryChannel | null = null;
    this.lifecycle = new WorkerLifecycle({
      probeTimeoutMs: options.probeTimeoutMs,
      onBinaryMessage: (msg) => binaryRef?.handleMessage(msg),
      onEndpointReset: (err) => binaryRef?.rejectAll(err),
    });
    this.binary = new WorkerBinaryChannel({
      ensureReady: () => this.lifecycle.acquire().ready,
      getReadyEndpoint: () => this.lifecycle.getReadyEndpoint(),
      previewTimeoutMs: options.previewTimeoutMs,
      exportTimeoutMs: options.exportTimeoutMs,
    });
    binaryRef = this.binary;
  }

  getPhase(): WorkerPhase {
    return this.lifecycle.getPhase();
  }

  getCloseInfo(): RpcCloseInfo | null {
    return this.lifecycle.getCloseInfo();
  }

  suspend(): void {
    void this.lifecycle.stop("suspend");
  }

  gracefulStop(timeoutMs?: number): Promise<void> {
    return this.lifecycle.stop("graceful", timeoutMs);
  }

  resume(): void {
    this.lifecycle.resume();
  }

  dispose(): void {
    void this.lifecycle.stop("dispose");
  }

  shutdown(timeoutMs?: number): Promise<void> {
    return this.lifecycle.stop("shutdown", timeoutMs);
  }

  acquire(): { ready: Promise<void>; send: (message: RpcClientFrame) => boolean } {
    return this.lifecycle.acquire();
  }

  reconnect(): Promise<void> {
    return this.lifecycle.reconnect();
  }

  probe(): void {
    this.lifecycle.probe();
  }

  readPreviewResource(
    projectId: string,
    relPath: string,
    options?: ReadOpfsPreviewOptions,
  ): Promise<OpfsPreviewResponse> {
    return this.binary.readPreviewResource(projectId, relPath, options);
  }

  exportProjectZip(
    projectId: string,
    mode?: ProjectExportMode,
  ): Promise<BrowserProjectExportResult> {
    return this.binary.exportProjectZip(projectId, mode);
  }

  send(message: RpcClientFrame): boolean {
    return this.lifecycle.send(message);
  }

  onFrame(listener: (frame: RpcServerFrame) => void): () => void {
    return this.lifecycle.onFrame(listener);
  }

  onClosed(listener: (info?: RpcCloseInfo) => void): () => void {
    return this.lifecycle.onClosed(listener);
  }

  onReopen(listener: () => void): () => void {
    return this.lifecycle.onReopen(listener);
  }
}

const runtimeWorker = new RuntimeWorker();

export function shutdownDefaultRuntimeWorker(timeoutMs?: number): Promise<void> {
  return runtimeWorker.shutdown(timeoutMs);
}

export function gracefulStopDefaultRuntimeWorker(timeoutMs?: number): Promise<void> {
  return runtimeWorker.gracefulStop(timeoutMs);
}

export function suspendDefaultRuntimeWorker(): void {
  runtimeWorker.suspend();
}

export function resumeDefaultRuntimeWorker(): void {
  runtimeWorker.resume();
}

export function probeDefaultRuntimeWorker(): void {
  runtimeWorker.probe();
}

export function readPreviewFromDefaultRuntimeWorker(
  projectId: string,
  relPath: string,
  options?: ReadOpfsPreviewOptions,
): Promise<OpfsPreviewResponse> {
  return runtimeWorker.readPreviewResource(projectId, relPath, options);
}

export function exportProjectZipFromDefaultRuntimeWorker(
  projectId: string,
  mode?: ProjectExportMode,
): Promise<BrowserProjectExportResult> {
  return runtimeWorker.exportProjectZip(projectId, mode);
}

export class RpcWorkerTransport implements RpcTransport {
  constructor(private readonly runtime: RuntimeWorker = runtimeWorker) {}

  connect(): Promise<void> {
    return this.runtime.acquire().ready;
  }

  reconnect(): Promise<void> {
    return this.runtime.reconnect();
  }

  getCloseInfo(): RpcCloseInfo | null {
    return this.runtime.getCloseInfo();
  }

  send(frame: RpcClientFrame): boolean {
    return this.runtime.send(frame);
  }

  onFrame(handler: (frame: RpcServerFrame) => void): () => void {
    return this.runtime.onFrame(handler);
  }

  onClosed(handler: (info?: RpcCloseInfo) => void): () => void {
    return this.runtime.onClosed(handler);
  }

  onReopen(handler: () => void): () => void {
    return this.runtime.onReopen(handler);
  }

  probe(): void {
    this.runtime.probe();
  }

  close(): void {}
}
