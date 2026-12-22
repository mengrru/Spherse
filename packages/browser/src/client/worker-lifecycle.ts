import { parseRpcServerFrame, type RpcClientFrame, type RpcServerFrame } from "@spherse/contracts";
import type { RpcCloseInfo } from "@spherse/rpc";
import {
  isWorkerEnvelopeFromWorker,
  type WorkerBinFromWorker,
  type WorkerCtrlFromWorker,
  type WorkerEnvelopeToWorker,
} from "../worker/protocol.js";

const BOOT_TIMEOUT_MS = 15_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 3_000;
const DEFAULT_GRACEFUL_STOP_TIMEOUT_MS = 1_000;
const DEFAULT_PROBE_TIMEOUT_MS = 5_000;

export type WorkerStopMode = "suspend" | "graceful" | "shutdown" | "dispose";

export type WorkerPhase = "idle" | "booting" | "ready" | "stopping" | "suspended" | "dead";

export interface WorkerEndpoint {
  postMessage(message: WorkerEnvelopeToWorker): void;
  addEventListener(type: "message", listener: (ev: MessageEvent) => void): void;
  removeEventListener?(type: "message", listener: (ev: MessageEvent) => void): void;
  onError(listener: (message: string) => void): () => void;
  dispose(): void;
}

interface PendingRespawn {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (err: Error) => void;
}

type StoppingOutcome = "idle" | "disposed" | "suspended" | "dead";

interface StoppingState {
  readonly phase: "stopping";
  readonly endpoint: WorkerEndpoint;
  readonly stopPromise: Promise<void>;
  readonly forceFinish: (outcome: StoppingOutcome, suppressClosed?: boolean) => void;
  readonly tightenTimeout: (timeoutMs: number) => void;
  readonly notifyClosedOnFinish: boolean;
  nextPhase: "idle" | "suspended" | "dead";
  pendingRespawn: PendingRespawn | null;
  probeRequested: boolean;
}

type WorkerState =
  | { readonly phase: "idle" }
  | {
      readonly phase: "booting";
      readonly endpoint: WorkerEndpoint;
      readonly readyPromise: Promise<void>;
      readonly resolveBoot: () => void;
      readonly rejectBoot: (err: Error) => void;
      readonly bootTimer: ReturnType<typeof setTimeout>;
      readonly detach: () => void;
    }
  | {
      readonly phase: "ready";
      readonly endpoint: WorkerEndpoint;
      readonly detach: () => void;
      probe: { readonly id: number; readonly timer: ReturnType<typeof setTimeout> } | null;
    }
  | StoppingState
  | { readonly phase: "suspended" }
  | { readonly phase: "dead"; readonly shutdownPromise: Promise<void> };

export interface WorkerLifecycleOptions {
  readonly probeTimeoutMs?: number;
  readonly onBinaryMessage?: (msg: WorkerBinFromWorker) => void;
  readonly onEndpointReset?: (err: Error) => void;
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
        const handler = (err: ErrorEvent) => listener(err?.message || "unknown");
        worker.onerror = handler;
        return () => {
          if (worker.onerror === handler) {
            worker.onerror = null;
          }
        };
      },
      dispose: () => {
        worker.terminate?.();
      },
    };
  }
  throw new Error("Web Workers are not supported in this browser");
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export class WorkerLifecycle {
  private readonly probeTimeoutMs: number;
  private readonly onBinaryMessage?: (msg: WorkerBinFromWorker) => void;
  private readonly onEndpointReset?: (err: Error) => void;
  private state: WorkerState = { phase: "idle" };
  private epoch = 0;
  private nextProbeId = 0;
  private hasAttemptedBoot = false;
  private everOpenedOrClosed = false;
  private closeInfo: RpcCloseInfo | null = null;
  private readonly frameListeners = new Set<(frame: RpcServerFrame) => void>();
  private readonly closedListeners = new Set<(info?: RpcCloseInfo) => void>();
  private readonly reopenListeners = new Set<() => void>();

  constructor(options: WorkerLifecycleOptions = {}) {
    this.probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    this.onBinaryMessage = options.onBinaryMessage;
    this.onEndpointReset = options.onEndpointReset;
  }

  private currentState(): WorkerState {
    return this.state;
  }

  getPhase(): WorkerPhase {
    return this.state.phase;
  }

  getCloseInfo(): RpcCloseInfo | null {
    return this.closeInfo;
  }

  getReadyEndpoint(): WorkerEndpoint | null {
    return this.state.phase === "ready" ? this.state.endpoint : null;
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

  private clearActiveProbe(): void {
    if (this.state.phase !== "ready" || !this.state.probe) return;
    clearTimeout(this.state.probe.timer);
    this.state.probe = null;
  }

  private disposeEndpointSafe(endpoint: WorkerEndpoint): void {
    try {
      endpoint.dispose();
    } catch {
      void 0;
    }
  }

  private getOrCreateStoppingRespawn(stopping: StoppingState): Promise<void> {
    if (stopping.pendingRespawn) return stopping.pendingRespawn.promise;
    let resolve!: () => void;
    let reject!: (err: Error) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    stopping.pendingRespawn = { promise, resolve, reject };
    return promise;
  }

  private rejectStoppingRespawn(stopping: StoppingState, err: Error): void {
    const pending = stopping.pendingRespawn;
    stopping.pendingRespawn = null;
    stopping.probeRequested = false;
    pending?.reject(err);
  }

  private enterStopping(
    endpoint: WorkerEndpoint,
    nextPhase: "idle" | "dead",
    timeoutMs: number,
    notifyClosedOnFinish: boolean,
  ): Promise<void> {
    let done = false;
    let resolveStop!: () => void;
    const stopPromise = new Promise<void>((resolve) => {
      resolveStop = resolve;
    });

    let deadline = Date.now() + timeoutMs;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let detachError = () => {};

    const onAckMessage = (ev: MessageEvent) => {
      if (isWorkerEnvelopeFromWorker(ev.data) && ev.data.ch === "ctrl" && ev.data.kind === "shutdown-ack") {
        finish(stoppingState.nextPhase);
      }
    };

    const finish = (outcome: StoppingOutcome, suppressClosed = false): void => {
      if (done) return;
      done = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      endpoint.removeEventListener?.("message", onAckMessage);
      detachError();
      this.disposeEndpointSafe(endpoint);

      const pendingRespawn = stoppingState.pendingRespawn;
      const probeRequested = stoppingState.probeRequested;
      stoppingState.pendingRespawn = null;
      stoppingState.probeRequested = false;

      const resolvedTarget: "idle" | "suspended" | "dead" =
        outcome === "disposed" ? (stoppingState.nextPhase === "dead" ? "dead" : "idle") : outcome;

      if (this.state === stoppingState) {
        this.epoch += 1;
        if (resolvedTarget === "dead") {
          this.state = { phase: "dead", shutdownPromise: stopPromise };
        } else if (resolvedTarget === "suspended") {
          this.state = { phase: "suspended" };
        } else {
          this.state = { phase: "idle" };
        }
      }

      if (stoppingState.notifyClosedOnFinish && !suppressClosed) {
        this.notifyClosedListeners();
      }

      resolveStop();

      if (outcome !== "idle") {
        if (pendingRespawn) {
          const reason =
            outcome === "dead"
              ? "spherse runtime worker shut down"
              : outcome === "suspended"
                ? "spherse runtime worker suspended"
                : "spherse runtime worker disposed";
          pendingRespawn.reject(new Error(reason));
        }
        return;
      }

      if (pendingRespawn) {
        const postState = this.currentState();
        if (postState.phase === "idle") {
          this.acquire().ready.then(pendingRespawn.resolve, pendingRespawn.reject);
        } else {
          const reason =
            postState.phase === "dead"
              ? "spherse runtime worker shut down"
              : postState.phase === "suspended"
                ? "spherse runtime worker suspended"
                : "spherse runtime worker unavailable";
          pendingRespawn.reject(new Error(reason));
        }
      } else if (probeRequested && this.currentState().phase === "idle") {
        this.acquire().ready.catch(() => {});
      }
    };

    const scheduleTimer = (ms: number): void => {
      if (timer !== null) {
        clearTimeout(timer);
      }
      deadline = Date.now() + ms;
      timer = setTimeout(() => {
        finish(stoppingState.nextPhase);
      }, Math.max(0, ms));
    };

    const stoppingState: StoppingState = {
      phase: "stopping",
      endpoint,
      stopPromise,
      forceFinish: (outcome, suppressClosed) => {
        finish(outcome, suppressClosed);
      },
      tightenTimeout: (nextMs) => {
        if (done) return;
        const nextDeadline = Date.now() + nextMs;
        if (nextDeadline < deadline) {
          scheduleTimer(nextMs);
        }
      },
      notifyClosedOnFinish,
      nextPhase,
      pendingRespawn: null,
      probeRequested: false,
    };

    this.epoch += 1;
    this.state = stoppingState;
    endpoint.addEventListener("message", onAckMessage);
    detachError = endpoint.onError(() => {
      finish(stoppingState.nextPhase);
    });
    scheduleTimer(timeoutMs);
    try {
      endpoint.postMessage({ ch: "ctrl", kind: "shutdown" });
    } catch {
      finish(stoppingState.nextPhase);
    }
    return stopPromise;
  }

  stop(mode: WorkerStopMode, timeoutMs?: number): Promise<void> {
    if (mode === "dispose") {
      this.epoch += 1;
      const current = this.state;
      if (current.phase === "booting") {
        clearTimeout(current.bootTimer);
        current.detach();
        this.state = { phase: "idle" };
        this.disposeEndpointSafe(current.endpoint);
        const err = new Error("spherse runtime worker disposed");
        this.onEndpointReset?.(err);
        current.rejectBoot(err);
        return Promise.resolve();
      }
      if (current.phase === "ready") {
        this.clearActiveProbe();
        current.detach();
        this.state = { phase: "idle" };
        this.disposeEndpointSafe(current.endpoint);
        this.onEndpointReset?.(new Error("spherse runtime worker disposed"));
        return Promise.resolve();
      }
      if (current.phase === "stopping") {
        this.rejectStoppingRespawn(current, new Error("spherse runtime worker disposed"));
        current.forceFinish("disposed", true);
        return Promise.resolve();
      }
      return Promise.resolve();
    }

    if (mode === "suspend") {
      const current = this.state;
      if (current.phase === "dead") return Promise.resolve();
      if (current.phase === "stopping") {
        if (current.nextPhase === "dead") return Promise.resolve();
        this.closeInfo = { reason: "closed" };
        this.onEndpointReset?.(new Error("spherse runtime worker suspended"));
        this.rejectStoppingRespawn(current, new Error("spherse runtime worker suspended"));
        current.nextPhase = "suspended";
        current.forceFinish("suspended", true);
        return Promise.resolve();
      }
      if (current.phase === "booting") {
        console.warn("[spherse-runtime-worker] resetting worker", { reason: "suspend" });
        clearTimeout(current.bootTimer);
        current.detach();
        this.epoch += 1;
        this.state = { phase: "suspended" };
        this.closeInfo = { reason: "closed" };
        this.disposeEndpointSafe(current.endpoint);
        const err = new Error("spherse runtime worker suspended");
        this.onEndpointReset?.(err);
        current.rejectBoot(err);
        this.notifyClosedListeners();
        return Promise.resolve();
      }
      if (current.phase === "ready") {
        console.warn("[spherse-runtime-worker] resetting worker", { reason: "suspend" });
        this.clearActiveProbe();
        current.detach();
        this.epoch += 1;
        this.state = { phase: "suspended" };
        this.closeInfo = { reason: "closed" };
        this.disposeEndpointSafe(current.endpoint);
        this.onEndpointReset?.(new Error("spherse runtime worker suspended"));
        this.notifyClosedListeners();
        return Promise.resolve();
      }
      this.epoch += 1;
      this.state = { phase: "suspended" };
      this.closeInfo = { reason: "closed" };
      this.onEndpointReset?.(new Error("spherse runtime worker suspended"));
      return Promise.resolve();
    }

    if (mode === "graceful") {
      const waitMs = timeoutMs ?? DEFAULT_GRACEFUL_STOP_TIMEOUT_MS;
      const current = this.state;
      if (current.phase === "dead") return current.shutdownPromise;
      if (current.phase === "stopping") {
        current.tightenTimeout(waitMs);
        return current.stopPromise;
      }
      if (current.phase === "idle" || current.phase === "suspended") {
        return Promise.resolve();
      }
      if (current.phase === "booting") {
        clearTimeout(current.bootTimer);
        current.detach();
        const err = new Error("spherse runtime worker stopped");
        this.closeInfo = { reason: "closed" };
        this.onEndpointReset?.(err);
        const stopPromise = this.enterStopping(current.endpoint, "idle", waitMs, false);
        current.rejectBoot(err);
        this.notifyClosedListeners();
        return stopPromise;
      }
      this.clearActiveProbe();
      current.detach();
      this.closeInfo = { reason: "closed" };
      this.onEndpointReset?.(new Error("spherse runtime worker stopped"));
      const stopPromise = this.enterStopping(current.endpoint, "idle", waitMs, false);
      this.notifyClosedListeners();
      return stopPromise;
    }

    const waitMs = timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
    const current = this.state;
    if (current.phase === "dead") return current.shutdownPromise;
    if (current.phase === "stopping") {
      this.closeInfo = { reason: "closed" };
      this.onEndpointReset?.(new Error("spherse runtime worker shut down"));
      current.nextPhase = "dead";
      this.rejectStoppingRespawn(current, new Error("spherse runtime worker shut down"));
      current.tightenTimeout(waitMs);
      return current.stopPromise;
    }
    if (current.phase === "idle" || current.phase === "suspended") {
      this.epoch += 1;
      this.closeInfo = { reason: "closed" };
      this.onEndpointReset?.(new Error("spherse runtime worker shut down"));
      const shutdownPromise = Promise.resolve();
      this.state = { phase: "dead", shutdownPromise };
      return shutdownPromise;
    }
    if (current.phase === "booting") {
      clearTimeout(current.bootTimer);
      current.detach();
      const err = new Error("spherse runtime worker shut down");
      this.closeInfo = { reason: "closed" };
      this.onEndpointReset?.(err);
      const stopPromise = this.enterStopping(current.endpoint, "dead", waitMs, true);
      current.rejectBoot(err);
      return stopPromise;
    }
    this.clearActiveProbe();
    current.detach();
    this.closeInfo = { reason: "closed" };
    this.onEndpointReset?.(new Error("spherse runtime worker shut down"));
    return this.enterStopping(current.endpoint, "dead", waitMs, true);
  }

  resume(): void {
    if (this.state.phase === "suspended") {
      this.epoch += 1;
      this.state = { phase: "idle" };
    } else if (this.state.phase === "stopping" && this.state.nextPhase === "suspended") {
      this.state.nextPhase = "idle";
    }
  }

  private handleEndpointFailure(endpoint: WorkerEndpoint, reason: string): void {
    const current = this.state;
    if (current.phase === "booting" && current.endpoint === endpoint) {
      console.warn("[spherse-runtime-worker] resetting worker", { reason });
      clearTimeout(current.bootTimer);
      current.detach();
      this.epoch += 1;
      this.state = { phase: "idle" };
      this.everOpenedOrClosed = true;
      this.closeInfo = { reason: "closed" };
      this.disposeEndpointSafe(endpoint);
      const err = new Error(reason);
      this.onEndpointReset?.(err);
      current.rejectBoot(err);
      return;
    }
    if (current.phase === "ready" && current.endpoint === endpoint) {
      console.warn("[spherse-runtime-worker] resetting worker", { reason });
      this.clearActiveProbe();
      current.detach();
      this.epoch += 1;
      this.state = { phase: "idle" };
      this.disposeEndpointSafe(endpoint);
      this.onEndpointReset?.(new Error("spherse runtime worker closed"));
      this.notifyClosedListeners();
    }
  }

  private handleCtrlMessage(endpoint: WorkerEndpoint, msg: WorkerCtrlFromWorker): void {
    if (msg.kind === "ready") {
      const current = this.state;
      if (current.phase !== "booting" || current.endpoint !== endpoint) return;
      clearTimeout(current.bootTimer);
      this.epoch += 1;
      this.state = {
        phase: "ready",
        endpoint,
        detach: current.detach,
        probe: null,
      };
      this.closeInfo = null;
      const shouldReopen = this.everOpenedOrClosed;
      this.everOpenedOrClosed = true;
      if (shouldReopen) {
        this.notifyReopenListeners();
      }
      current.resolveBoot();
      return;
    }
    if (msg.kind === "pong") {
      if (this.state.phase === "ready" && this.state.endpoint === endpoint && this.state.probe?.id === msg.id) {
        this.clearActiveProbe();
      }
      return;
    }
    if (msg.kind === "error") {
      const detail = typeof msg.message === "string" && msg.message ? msg.message : "unknown";
      this.handleEndpointFailure(endpoint, `spherse runtime worker init failed: ${detail}`);
    }
  }

  private handleRpcMessage(endpoint: WorkerEndpoint, rawFrame: string | RpcServerFrame): void {
    if (this.state.phase !== "ready" || this.state.endpoint !== endpoint) return;
    const parsed = typeof rawFrame === "string" ? safeJsonParse(rawFrame) : rawFrame;
    if (!parsed || typeof parsed !== "object") return;
    let frame: RpcServerFrame;
    try {
      frame = parseRpcServerFrame(parsed);
    } catch {
      return;
    }
    if (this.state.probe !== null) {
      this.clearActiveProbe();
    }
    for (const listener of [...this.frameListeners]) {
      listener(frame);
    }
  }

  acquire(): { ready: Promise<void>; send: (message: RpcClientFrame) => boolean } {
    const current = this.state;
    if (current.phase === "dead") {
      return {
        ready: Promise.reject(new Error("spherse runtime worker shut down")),
        send: () => false,
      };
    }
    if (current.phase === "suspended") {
      this.hasAttemptedBoot = true;
      this.everOpenedOrClosed = true;
      return {
        ready: Promise.reject(new Error("spherse runtime worker suspended")),
        send: () => false,
      };
    }
    if (current.phase === "stopping") {
      if (current.nextPhase === "dead") {
        return {
          ready: Promise.reject(new Error("spherse runtime worker shut down")),
          send: () => false,
        };
      }
      if (current.nextPhase === "suspended") {
        this.hasAttemptedBoot = true;
        this.everOpenedOrClosed = true;
        return {
          ready: Promise.reject(new Error("spherse runtime worker suspended")),
          send: () => false,
        };
      }
      this.hasAttemptedBoot = true;
      return {
        ready: this.getOrCreateStoppingRespawn(current),
        send: (message) => this.send(message),
      };
    }
    if (current.phase === "ready") {
      this.hasAttemptedBoot = true;
      return {
        ready: Promise.resolve(),
        send: (message) => this.send(message),
      };
    }
    if (current.phase === "booting") {
      this.hasAttemptedBoot = true;
      return {
        ready: current.readyPromise,
        send: (message) => this.send(message),
      };
    }

    this.hasAttemptedBoot = true;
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

    let resolveBoot!: () => void;
    let rejectBoot!: (err: Error) => void;
    const readyPromise = new Promise<void>((resolve, reject) => {
      resolveBoot = resolve;
      rejectBoot = reject;
    });

    const onMessage = (ev: MessageEvent) => {
      if (
        (this.state.phase !== "booting" && this.state.phase !== "ready") ||
        this.state.endpoint !== endpoint
      ) {
        return;
      }
      if (!isWorkerEnvelopeFromWorker(ev.data)) return;
      if (ev.data.ch === "ctrl") {
        this.handleCtrlMessage(endpoint, ev.data);
      } else if (ev.data.ch === "bin") {
        this.onBinaryMessage?.(ev.data);
      } else if (ev.data.ch === "rpc") {
        this.handleRpcMessage(endpoint, ev.data.frame);
      }
    };

    const detachError = endpoint.onError((message) => {
      this.handleEndpointFailure(endpoint, `spherse runtime worker failed: ${message}`);
    });
    const detach = () => {
      endpoint.removeEventListener?.("message", onMessage);
      detachError();
    };

    const bootTimer = setTimeout(() => {
      this.handleEndpointFailure(endpoint, "spherse runtime worker boot timeout");
    }, BOOT_TIMEOUT_MS);

    this.epoch += 1;
    this.state = {
      phase: "booting",
      endpoint,
      readyPromise,
      resolveBoot,
      rejectBoot,
      bootTimer,
      detach,
    };
    endpoint.addEventListener("message", onMessage);

    return {
      ready: readyPromise,
      send: (message) => this.send(message),
    };
  }

  reconnect(): Promise<void> {
    const current = this.state;
    if (current.phase === "dead") {
      return Promise.reject(new Error("spherse runtime worker shut down"));
    }
    if (current.phase === "suspended") {
      return Promise.reject(new Error("spherse runtime worker suspended"));
    }
    if (current.phase === "booting") {
      return current.readyPromise;
    }
    if (current.phase === "stopping") {
      if (current.nextPhase === "dead") {
        return Promise.reject(new Error("spherse runtime worker shut down"));
      }
      if (current.nextPhase === "suspended") {
        return Promise.reject(new Error("spherse runtime worker suspended"));
      }
      this.hasAttemptedBoot = true;
      return this.getOrCreateStoppingRespawn(current);
    }
    if (current.phase === "ready") {
      this.everOpenedOrClosed = true;
      console.warn("[spherse-runtime-worker] resetting worker", { reason: "reconnect" });
      this.clearActiveProbe();
      current.detach();
      this.epoch += 1;
      const savedEpoch = this.epoch;
      this.state = { phase: "idle" };
      this.disposeEndpointSafe(current.endpoint);
      this.onEndpointReset?.(new Error("spherse runtime worker reconnecting"));
      this.notifyClosedListeners();
      const postState = this.currentState();
      if (postState.phase !== "idle" || this.epoch !== savedEpoch) {
        if (postState.phase === "booting") return postState.readyPromise;
        if (postState.phase === "ready") return Promise.resolve();
        if (postState.phase === "dead") {
          return Promise.reject(new Error("spherse runtime worker shut down"));
        }
        if (postState.phase === "suspended") {
          return Promise.reject(new Error("spherse runtime worker suspended"));
        }
        return Promise.reject(new Error("spherse runtime worker disposed"));
      }
      return this.acquire().ready;
    }

    if (this.closeInfo !== null) {
      this.everOpenedOrClosed = true;
    }
    return this.acquire().ready;
  }

  probe(): void {
    if (!this.hasAttemptedBoot) return;
    const current = this.state;
    if (current.phase === "dead" || current.phase === "suspended" || current.phase === "booting") {
      return;
    }
    if (current.phase === "stopping") {
      if (current.nextPhase === "idle") {
        current.probeRequested = true;
      }
      return;
    }
    if (current.phase === "idle") {
      this.acquire().ready.catch(() => {});
      return;
    }
    if (current.probe !== null) return;

    const target = current.endpoint;
    const id = ++this.nextProbeId;
    const timer = setTimeout(() => {
      if (this.state.phase !== "ready" || this.state.endpoint !== target || this.state.probe?.id !== id) {
        return;
      }
      this.clearActiveProbe();
      console.warn("[spherse-runtime-worker] resetting worker", { reason: "probe-timeout" });
      const active = this.state;
      active.detach();
      this.epoch += 1;
      const savedEpoch = this.epoch;
      this.state = { phase: "idle" };
      this.disposeEndpointSafe(target);
      this.onEndpointReset?.(new Error("spherse runtime worker closed"));
      this.notifyClosedListeners();
      if (this.currentState().phase === "idle" && this.epoch === savedEpoch) {
        this.acquire().ready.catch(() => {});
      }
    }, this.probeTimeoutMs);

    current.probe = { id, timer };

    try {
      target.postMessage({ ch: "ctrl", kind: "ping", id });
    } catch {
      const afterThrow = this.currentState();
      if (afterThrow.phase === "ready" && afterThrow.endpoint === target) {
        this.clearActiveProbe();
        console.warn("[spherse-runtime-worker] resetting worker", { reason: "probe-post-failed" });
        afterThrow.detach();
        this.epoch += 1;
        const savedEpoch = this.epoch;
        this.state = { phase: "idle" };
        this.disposeEndpointSafe(target);
        this.onEndpointReset?.(new Error("spherse runtime worker closed"));
        this.notifyClosedListeners();
        if (this.currentState().phase === "idle" && this.epoch === savedEpoch) {
          this.acquire().ready.catch(() => {});
        }
      }
    }
  }

  send(message: RpcClientFrame): boolean {
    if (this.state.phase !== "ready") return false;
    this.state.endpoint.postMessage({ ch: "rpc", frame: message });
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
