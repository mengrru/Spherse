import type { ProjectExportMode } from "@spherse/core";
import { parseRpcServerFrame, type RpcClientFrame, type RpcServerFrame } from "@spherse/contracts";
import type { RpcCloseInfo, RpcTransport } from "@spherse/rpc";
import type { BrowserProjectExportResult } from "../project-export.js";
import type { OpfsPreviewResponse, ReadOpfsPreviewOptions } from "../sandbox/opfs-preview.js";

const READY_SIGNAL = "spherse-worker-ready";
const ERROR_SIGNAL = "spherse-worker-error";
const SHUTDOWN_SIGNAL = "spherse-worker-shutdown";
const SHUTDOWN_ACK_SIGNAL = "spherse-worker-shutdown-ack";
const PING_SIGNAL = "spherse-worker-ping";
const PONG_SIGNAL = "spherse-worker-pong";
const BIN_REQ_SIGNAL = "spherse-worker-bin-req";
const BIN_RES_SIGNAL = "spherse-worker-bin-res";
const BOOT_TIMEOUT_MS = 15_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 3_000;
const DEFAULT_GRACEFUL_STOP_TIMEOUT_MS = 1_000;
const DEFAULT_PROBE_TIMEOUT_MS = 5_000;
const PREVIEW_BIN_TIMEOUT_MS = 15_000;
const EXPORT_BIN_TIMEOUT_MS = 60_000;

interface WorkerBinResponseError {
  readonly message: string;
  readonly name?: string;
}

interface WorkerBinResponseMessage {
  readonly type: typeof BIN_RES_SIGNAL;
  readonly id: number;
  readonly ok: boolean;
  readonly preview?: OpfsPreviewResponse;
  readonly zip?: { readonly filename: string; readonly body: ArrayBuffer };
  readonly error?: string | WorkerBinResponseError;
}

interface PendingBinaryRequest {
  readonly resolve: (res: WorkerBinResponseMessage) => void;
  readonly reject: (err: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface PendingGracefulStop {
  readonly promise: Promise<void>;
  readonly forceFinish: () => void;
}

export interface RuntimeWorkerOptions {
  readonly probeTimeoutMs?: number;
  readonly previewTimeoutMs?: number;
  readonly exportTimeoutMs?: number;
}

interface WorkerEndpoint {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (ev: MessageEvent) => void): void;
  removeEventListener?(type: "message", listener: (ev: MessageEvent) => void): void;
  onError(listener: (message: string) => void): void;
  dispose(): void;
}

function createWorkerEndpoint(): WorkerEndpoint {
  if (typeof Worker === "function") {
    const worker = new Worker(new URL("../worker/index.ts", import.meta.url), {
      type: "module",
      name: "spherse-runtime",
    });
    return {
      postMessage: (message) => worker.postMessage(message),
      addEventListener: (type, listener) => worker.addEventListener(type, listener),
      removeEventListener: (type, listener) => worker.removeEventListener?.(type, listener),
      onError: (listener) => {
        worker.onerror = (err) => listener(err?.message || "unknown");
      },
      dispose: () => {
        worker.terminate?.();
      },
    };
  }
  throw new Error("Web Workers are not supported in this browser");
}

export class RuntimeWorker {
  private readonly probeTimeoutMs: number;
  private readonly previewTimeoutMs: number;
  private readonly exportTimeoutMs: number;
  private endpoint: WorkerEndpoint | null = null;
  private readyPromise: Promise<void> | null = null;
  private rejectPendingBoot: ((err: Error) => void) | null = null;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private probeTimer: ReturnType<typeof setTimeout> | null = null;
  private activeProbeId: number | null = null;
  private nextProbeId = 0;
  private nextBinaryReqId = 0;
  private readonly pendingBinaryRequests = new Map<number, PendingBinaryRequest>();
  private pagehideRegistered = false;
  private hasAttemptedBoot = false;
  private everOpenedOrClosed = false;
  private endpointReady = false;
  private suspended = false;
  private shutDown = false;
  private shutdownPromise: Promise<void> | null = null;
  private readonly pendingStops = new Set<PendingGracefulStop>();
  private reconnectPromise: Promise<void> | null = null;
  private closeInfo: RpcCloseInfo | null = null;
  private readonly frameListeners = new Set<(frame: RpcServerFrame) => void>();
  private readonly closedListeners = new Set<(info?: RpcCloseInfo) => void>();
  private readonly reopenListeners = new Set<() => void>();
  private readonly handlePagehide = () => {
    this.suspend();
  };

  constructor(options: RuntimeWorkerOptions = {}) {
    this.probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    this.previewTimeoutMs = options.previewTimeoutMs ?? PREVIEW_BIN_TIMEOUT_MS;
    this.exportTimeoutMs = options.exportTimeoutMs ?? EXPORT_BIN_TIMEOUT_MS;
  }

  private rejectPendingBinaryRequests(err: Error): void {
    if (this.pendingBinaryRequests.size === 0) return;
    const entries = [...this.pendingBinaryRequests.values()];
    this.pendingBinaryRequests.clear();
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
  }

  private clearBootTimer(): void {
    if (this.bootTimer !== null) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
  }

  private clearProbe(): void {
    if (this.probeTimer !== null) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
    this.activeProbeId = null;
  }

  private registerPagehide(): void {
    if (this.pagehideRegistered || typeof globalThis.addEventListener !== "function") return;
    this.pagehideRegistered = true;
    globalThis.addEventListener("pagehide", this.handlePagehide);
  }

  private unregisterPagehide(): void {
    if (!this.pagehideRegistered || typeof globalThis.removeEventListener !== "function") return;
    globalThis.removeEventListener("pagehide", this.handlePagehide);
    this.pagehideRegistered = false;
  }

  private notifyClosedListeners(): void {
    this.everOpenedOrClosed = true;
    const info: RpcCloseInfo = { reason: "closed" };
    this.closeInfo = info;
    for (const listener of [...this.closedListeners]) {
      try {
        listener(info);
      } catch {
        void 0;
      }
    }
  }

  private notifyReopenListeners(): void {
    for (const listener of [...this.reopenListeners]) {
      try {
        listener();
      } catch {
        void 0;
      }
    }
  }

  getCloseInfo(): RpcCloseInfo | null {
    return this.closeInfo;
  }

  private forceFinishPendingStops(): void {
    if (this.pendingStops.size === 0) return;
    for (const stop of [...this.pendingStops]) {
      stop.forceFinish();
    }
  }

  suspend(): void {
    if (this.shutDown) return;
    this.suspended = true;
    this.closeInfo = { reason: "closed" };
    this.unregisterPagehide();
    this.clearProbe();
    this.rejectPendingBinaryRequests(new Error("spherse runtime worker suspended"));
    this.forceFinishPendingStops();
    if (this.endpoint) {
      console.warn("[spherse-runtime-worker] resetting worker", { reason: "suspend" });
      this.resetEndpoint(this.endpoint, true, new Error("spherse runtime worker suspended"));
    } else {
      this.clearBootTimer();
    }
  }

  gracefulStop(timeoutMs = DEFAULT_GRACEFUL_STOP_TIMEOUT_MS): Promise<void> {
    if (this.shutDown) {
      return this.shutdownPromise ?? Promise.resolve();
    }
    const priorStops = [...this.pendingStops].map((stop) => stop.promise);
    const target = this.endpoint;
    if (!target) {
      if (priorStops.length === 0) return Promise.resolve();
      return Promise.all(priorStops).then(() => {});
    }
    this.clearBootTimer();
    this.clearProbe();
    this.rejectPendingBinaryRequests(new Error("spherse runtime worker stopped"));
    const rejectBoot = this.rejectPendingBoot;
    this.rejectPendingBoot = null;
    this.endpoint = null;
    this.readyPromise = null;
    this.endpointReady = false;
    this.reconnectPromise = null;
    this.closeInfo = { reason: "closed" };
    if (rejectBoot) {
      rejectBoot(new Error("spherse runtime worker stopped"));
    }

    let done = false;
    let forceFinish!: () => void;
    let entry: PendingGracefulStop | null = null;
    const stopPromise = new Promise<void>((resolve) => {
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        target.removeEventListener?.("message", onMessage);
        if (entry) {
          this.pendingStops.delete(entry);
        }
        try {
          target.dispose();
        } catch {
          void 0;
        }
        resolve();
      };
      forceFinish = finish;
      const onMessage = (ev: MessageEvent) => {
        const data = ev.data as { type?: unknown } | undefined;
        if (data?.type === SHUTDOWN_ACK_SIGNAL) {
          finish();
        }
      };
      const timer = setTimeout(finish, timeoutMs);
      target.addEventListener("message", onMessage);
      try {
        target.postMessage({ type: SHUTDOWN_SIGNAL });
      } catch {
        finish();
      }
    });
    if (!done) {
      entry = { promise: stopPromise, forceFinish };
      this.pendingStops.add(entry);
    }
    this.notifyClosedListeners();
    if (priorStops.length > 0) {
      return Promise.all([...priorStops, stopPromise]).then(() => {});
    }
    return stopPromise;
  }

  resume(): void {
    if (this.shutDown) return;
    this.suspended = false;
  }

  dispose(): void {
    this.unregisterPagehide();
    this.clearProbe();
    this.rejectPendingBinaryRequests(new Error("spherse runtime worker disposed"));
    this.forceFinishPendingStops();
    if (this.endpoint) {
      this.resetEndpoint(this.endpoint, false, new Error("spherse runtime worker disposed"));
    } else {
      this.clearBootTimer();
    }
  }

  shutdown(timeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.shutDown = true;
    this.suspended = false;
    this.closeInfo = { reason: "closed" };
    this.clearProbe();
    this.clearBootTimer();
    this.rejectPendingBinaryRequests(new Error("spherse runtime worker shut down"));
    this.shutdownPromise = (async () => {
      const target = this.endpoint;
      const inFlightStops = [...this.pendingStops].map((stop) => stop.promise);
      if (!target) {
        if (inFlightStops.length > 0) {
          await Promise.all(inFlightStops);
        }
        this.dispose();
        return;
      }
      const stopTarget = new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          target.removeEventListener?.("message", onMessage);
          resolve();
        };
        const onMessage = (ev: MessageEvent) => {
          const data = ev.data as { type?: unknown } | undefined;
          if (data?.type === SHUTDOWN_ACK_SIGNAL) {
            finish();
          }
        };
        const timer = setTimeout(finish, timeoutMs);
        target.addEventListener("message", onMessage);
        try {
          target.postMessage({ type: SHUTDOWN_SIGNAL });
        } catch {
          finish();
        }
      });
      await Promise.all([...inFlightStops, stopTarget]);
      this.dispose();
      this.notifyClosedListeners();
    })();
    return this.shutdownPromise;
  }

  private resetEndpoint(target: WorkerEndpoint, notifyClosed: boolean, bootRejectError?: Error): void {
    if (this.endpoint !== target) return;
    this.clearBootTimer();
    this.clearProbe();
    this.rejectPendingBinaryRequests(bootRejectError ?? new Error("spherse runtime worker closed"));
    const rejectBoot = this.rejectPendingBoot;
    this.rejectPendingBoot = null;
    this.endpoint = null;
    this.readyPromise = null;
    this.endpointReady = false;
    try {
      target.dispose();
    } catch {
      void 0;
    }
    if (bootRejectError && rejectBoot) {
      rejectBoot(bootRejectError);
    }
    if (notifyClosed) {
      this.notifyClosedListeners();
    }
  }

  acquire(): { ready: Promise<void>; send: (message: RpcClientFrame) => boolean } {
    if (this.shutDown) {
      return {
        ready: Promise.reject(new Error("spherse runtime worker shut down")),
        send: () => false,
      };
    }
    if (this.suspended) {
      this.hasAttemptedBoot = true;
      this.everOpenedOrClosed = true;
      return {
        ready: Promise.reject(new Error("spherse runtime worker suspended")),
        send: () => false,
      };
    }
    this.hasAttemptedBoot = true;
    if (!this.endpoint) {
      let endpoint: WorkerEndpoint;
      try {
        endpoint = createWorkerEndpoint();
      } catch (err) {
        this.everOpenedOrClosed = true;
        return {
          ready: Promise.reject(err instanceof Error ? err : new Error(String(err))),
          send: () => false,
        };
      }
      this.endpoint = endpoint;
      this.endpointReady = false;
      this.registerPagehide();

      let settled = false;
      this.readyPromise = new Promise<void>((resolve, reject) => {
        this.rejectPendingBoot = (err: Error) => {
          if (settled) return;
          settled = true;
          reject(err);
        };
        const failBoot = (message: string) => {
          if (this.shutDown || this.endpoint !== endpoint) return;
          console.warn("[spherse-runtime-worker] resetting worker", { reason: message });
          if (settled) {
            this.resetEndpoint(endpoint, true);
            return;
          }
          settled = true;
          this.everOpenedOrClosed = true;
          this.closeInfo = { reason: "closed" };
          this.rejectPendingBoot = null;
          this.resetEndpoint(endpoint, false);
          reject(new Error(message));
        };

        this.bootTimer = setTimeout(() => {
          failBoot("spherse runtime worker boot timeout");
        }, BOOT_TIMEOUT_MS);

        endpoint.addEventListener("message", (ev: MessageEvent) => {
          if (this.endpoint !== endpoint) return;
          const data = ev.data as { type?: unknown; message?: unknown; id?: unknown } | undefined;
          if (data?.type === READY_SIGNAL) {
            if (this.shutDown || settled) return;
            settled = true;
            this.endpointReady = true;
            this.closeInfo = null;
            this.rejectPendingBoot = null;
            this.clearBootTimer();
            const shouldReopen = this.everOpenedOrClosed;
            this.everOpenedOrClosed = true;
            if (shouldReopen) {
              this.notifyReopenListeners();
            }
            resolve();
            return;
          }
          if (data?.type === PONG_SIGNAL) {
            if (typeof data.id === "number" && data.id === this.activeProbeId) {
              this.clearProbe();
            }
            return;
          }
          if (data?.type === BIN_RES_SIGNAL) {
            const res = data as unknown as WorkerBinResponseMessage;
            if (typeof res.id !== "number") return;
            const pending = this.pendingBinaryRequests.get(res.id);
            if (!pending) return;
            this.pendingBinaryRequests.delete(res.id);
            clearTimeout(pending.timer);
            if (res.ok) {
              pending.resolve(res);
            } else {
              pending.reject(toBinaryResponseError(res.error));
            }
            return;
          }
          if (data?.type === ERROR_SIGNAL) {
            const detail = typeof data.message === "string" && data.message ? data.message : "unknown";
            failBoot(`spherse runtime worker init failed: ${detail}`);
          }
        });

        endpoint.onError((message) => {
          failBoot(`spherse runtime worker failed: ${message}`);
        });
      });

      endpoint.addEventListener("message", (ev: MessageEvent) => {
        if (this.endpoint !== endpoint) return;
        const parsed = typeof ev.data === "string" ? safeJsonParse(ev.data) : ev.data;
        if (!parsed || typeof parsed !== "object") return;
        const signal = (parsed as { type?: unknown }).type;
        if (
          signal === READY_SIGNAL ||
          signal === ERROR_SIGNAL ||
          signal === SHUTDOWN_SIGNAL ||
          signal === SHUTDOWN_ACK_SIGNAL ||
          signal === PING_SIGNAL ||
          signal === PONG_SIGNAL ||
          signal === BIN_REQ_SIGNAL ||
          signal === BIN_RES_SIGNAL
        ) {
          return;
        }
        let frame: RpcServerFrame;
        try {
          frame = parseRpcServerFrame(parsed);
        } catch {
          return;
        }
        if (this.activeProbeId !== null) {
          this.clearProbe();
        }
        for (const listener of [...this.frameListeners]) listener(frame);
      });
    }
    return {
      ready: this.endpointReady ? Promise.resolve() : this.readyPromise!,
      send: (message) => this.send(message),
    };
  }

  reconnect(): Promise<void> {
    if (this.shutDown) {
      return Promise.reject(new Error("spherse runtime worker shut down"));
    }
    if (this.suspended) {
      return Promise.reject(new Error("spherse runtime worker suspended"));
    }
    if (this.reconnectPromise) {
      return this.reconnectPromise;
    }
    if (this.endpoint && !this.endpointReady && this.readyPromise) {
      return this.readyPromise;
    }
    if (this.endpoint) {
      this.everOpenedOrClosed = true;
      console.warn("[spherse-runtime-worker] resetting worker", { reason: "reconnect" });
      this.resetEndpoint(this.endpoint, true, new Error("spherse runtime worker reconnecting"));
    } else if (this.closeInfo !== null) {
      this.everOpenedOrClosed = true;
    }
    const pending = this.acquire().ready.finally(() => {
      if (this.reconnectPromise === pending) {
        this.reconnectPromise = null;
      }
    });
    this.reconnectPromise = pending;
    return pending;
  }

  probe(): void {
    if (this.shutDown || this.suspended || !this.hasAttemptedBoot) return;
    if (!this.endpoint) {
      this.acquire().ready.catch(() => {});
      return;
    }
    if (!this.endpointReady || this.activeProbeId !== null) return;
    const target = this.endpoint;
    const id = ++this.nextProbeId;
    this.activeProbeId = id;
    try {
      target.postMessage({ type: PING_SIGNAL, id });
    } catch {
      console.warn("[spherse-runtime-worker] resetting worker", { reason: "probe-post-failed" });
      this.resetEndpoint(target, true);
      if (!this.shutDown && !this.suspended) {
        this.acquire().ready.catch(() => {});
      }
      return;
    }
    if (this.shutDown || this.suspended || this.endpoint !== target || this.activeProbeId !== id) {
      return;
    }
    this.probeTimer = setTimeout(() => {
      if (this.shutDown || this.suspended || this.endpoint !== target || this.activeProbeId !== id) {
        return;
      }
      this.clearProbe();
      console.warn("[spherse-runtime-worker] resetting worker", { reason: "probe-timeout" });
      this.resetEndpoint(target, true);
      if (!this.shutDown && !this.suspended) {
        this.acquire().ready.catch(() => {});
      }
    }, this.probeTimeoutMs);
  }

  private async requestBinary(
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<WorkerBinResponseMessage> {
    await this.acquire().ready;
    if (this.shutDown || this.suspended || !this.endpoint || !this.endpointReady) {
      throw new Error("spherse runtime worker unavailable");
    }
    const target = this.endpoint;
    const id = ++this.nextBinaryReqId;
    return new Promise<WorkerBinResponseMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pendingBinaryRequests.delete(id)) return;
        const err = new Error("worker binary request timeout");
        err.name = "TimeoutError";
        reject(err);
      }, timeoutMs);
      this.pendingBinaryRequests.set(id, { resolve, reject, timer });
      try {
        target.postMessage({ ...payload, type: BIN_REQ_SIGNAL, id });
      } catch (err) {
        this.pendingBinaryRequests.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async readPreviewResource(
    projectId: string,
    relPath: string,
    options?: ReadOpfsPreviewOptions,
  ): Promise<OpfsPreviewResponse> {
    const res = await this.requestBinary(
      {
        op: "preview",
        projectId,
        relPath,
        ...(options !== undefined ? { options } : {}),
      },
      this.previewTimeoutMs,
    );
    if (!res.preview) {
      throw new Error("worker preview response missing payload");
    }
    return res.preview;
  }

  async exportProjectZip(
    projectId: string,
    mode?: ProjectExportMode,
  ): Promise<BrowserProjectExportResult> {
    const res = await this.requestBinary(
      {
        op: "export-zip",
        projectId,
        ...(mode !== undefined ? { mode } : {}),
      },
      this.exportTimeoutMs,
    );
    if (!res.zip) {
      throw new Error("worker export response missing payload");
    }
    return {
      filename: res.zip.filename,
      blob: new Blob([res.zip.body], { type: "application/zip" }),
    };
  }

  send(message: RpcClientFrame): boolean {
    if (this.shutDown || this.suspended || !this.endpoint || !this.endpointReady) return false;
    this.endpoint.postMessage(message);
    return true;
  }

  onFrame(listener: (frame: RpcServerFrame) => void): () => void {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  onClosed(listener: (info?: RpcCloseInfo) => void): () => void {
    this.closedListeners.add(listener);
    return () => this.closedListeners.delete(listener);
  }

  onReopen(listener: () => void): () => void {
    this.reopenListeners.add(listener);
    return () => this.reopenListeners.delete(listener);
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

function toBinaryResponseError(error: string | WorkerBinResponseError | undefined): Error {
  if (typeof error === "string") {
    return new Error(error || "worker binary request failed");
  }
  const err = new Error(error?.message || "worker binary request failed");
  if (error?.name) {
    err.name = error.name;
  }
  return err;
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
