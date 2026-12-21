import { afterEach, describe, expect, it, vi } from "vitest";
import { RpcWorkerTransport, RuntimeWorker } from "../client/runtime-transport.js";

const READY_SIGNAL = "spherse-worker-ready";
const ERROR_SIGNAL = "spherse-worker-error";
const CLOSED_SIGNAL = "spherse-worker-closed";
const SHUTDOWN_SIGNAL = "spherse-worker-shutdown";
const SHUTDOWN_ACK_SIGNAL = "spherse-worker-shutdown-ack";
const PING_SIGNAL = "spherse-worker-ping";
const PONG_SIGNAL = "spherse-worker-pong";

interface FakePort {
  postMessage: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
  emit(data: unknown): void;
  triggerError(message: string): void;
}

const activeRuntimes: RuntimeWorker[] = [];

function createIsolatedTransport(): { runtime: RuntimeWorker; transport: RpcWorkerTransport } {
  const runtime = new RuntimeWorker();
  activeRuntimes.push(runtime);
  return { runtime, transport: new RpcWorkerTransport(runtime) };
}

function installFakeDedicatedWorker(): { port: FakePort; createdCount: () => number } {
  let count = 0;
  let activeListeners = new Set<(ev: MessageEvent) => void>();
  let onerror: ((event: ErrorEvent) => void) | null = null;
  const postMessage = vi.fn();
  const terminate = vi.fn();

  class FakeWorker {
    constructor() {
      count += 1;
      activeListeners = new Set();
    }
    postMessage = postMessage;
    terminate = terminate;
    addEventListener(_type: string, listener: (ev: MessageEvent) => void) {
      activeListeners.add(listener);
    }
    removeEventListener(_type: string, listener: (ev: MessageEvent) => void) {
      activeListeners.delete(listener);
    }
    set onerror(fn: ((event: ErrorEvent) => void) | null) {
      onerror = fn;
    }
    get onerror() {
      return onerror;
    }
  }
  vi.stubGlobal("Worker", FakeWorker);
  return {
    createdCount: () => count,
    port: {
      postMessage,
      terminate,
      emit: (data) => {
        for (const listener of [...activeListeners]) listener({ data } as MessageEvent);
      },
      triggerError: (message) => {
        onerror?.({ message } as ErrorEvent);
      },
    },
  };
}

async function connectTransport(): Promise<{
  runtime: RuntimeWorker;
  transport: RpcWorkerTransport;
  port: FakePort;
  createdCount: () => number;
}> {
  const { port, createdCount } = installFakeDedicatedWorker();
  const { runtime, transport } = createIsolatedTransport();
  const connected = transport.connect();
  port.emit({ type: READY_SIGNAL });
  await connected;
  return { runtime, transport, port, createdCount };
}

describe("RpcWorkerTransport lifecycle and shutdown", () => {
  afterEach(() => {
    for (const runtime of activeRuntimes.splice(0)) runtime.dispose();
    vi.unstubAllGlobals();
  });

  it("always uses DedicatedWorker even when SharedWorker exists", async () => {
    const sharedCtor = vi.fn();
    vi.stubGlobal("SharedWorker", sharedCtor);
    const { port, transport } = await connectTransport();

    transport.send({ type: "ping" });
    expect(sharedCtor).not.toHaveBeenCalled();
    expect(port.postMessage).toHaveBeenCalledWith({ type: "ping" });
  });

  it("terminates the DedicatedWorker on non-persisted pagehide", async () => {
    const { port } = await connectTransport();

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));

    expect(port.terminate).toHaveBeenCalledTimes(1);
  });

  it("suspends and terminates the DedicatedWorker on persisted pagehide so bfcache never retains locks", async () => {
    const { port, transport } = await connectTransport();
    const onClosed = vi.fn();
    transport.onClosed(onClosed);

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));

    expect(port.terminate).toHaveBeenCalledTimes(1);
    expect(onClosed).toHaveBeenCalledTimes(1);
    await expect(transport.connect()).rejects.toThrow("spherse runtime worker suspended");
  });

  it("gracefully stops the active worker without suspending, coordinates with shutdown, and lets a fresh worker boot", async () => {
    const { runtime, transport, port, createdCount } = await connectTransport();
    const onClosed = vi.fn();
    const onReopen = vi.fn();
    transport.onClosed(onClosed);
    transport.onReopen(onReopen);

    port.postMessage.mockImplementation((msg: { type?: string }) => {
      if (msg?.type === SHUTDOWN_SIGNAL) {
        queueMicrotask(() => port.emit({ type: SHUTDOWN_ACK_SIGNAL }));
      }
    });

    await runtime.gracefulStop(1_000);
    expect(port.postMessage).toHaveBeenCalledWith({ type: SHUTDOWN_SIGNAL });
    expect(port.terminate).toHaveBeenCalledTimes(1);
    expect(onClosed).toHaveBeenCalledTimes(1);

    const nextConnect = transport.connect();
    expect(createdCount()).toBe(2);
    port.emit({ type: READY_SIGNAL });
    await expect(nextConnect).resolves.toBeUndefined();
    expect(onReopen).toHaveBeenCalledTimes(1);
  });

  it("does not double-emit onClosed when shutdown overlaps an in-flight gracefulStop", async () => {
    vi.useFakeTimers();
    try {
      const { runtime, transport, port } = await connectTransport();
      const onClosed = vi.fn();
      transport.onClosed(onClosed);

      const stopPromise = runtime.gracefulStop(500);
      expect(onClosed).toHaveBeenCalledTimes(1);

      const shutdownPromise = runtime.shutdown(1_000);
      await vi.advanceTimersByTimeAsync(500);
      await Promise.all([stopPromise, shutdownPromise]);

      expect(port.terminate).toHaveBeenCalledTimes(1);
      expect(onClosed).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("force-finishes an in-flight gracefulStop immediately when suspend runs", async () => {
    vi.useFakeTimers();
    try {
      const { runtime, port } = await connectTransport();
      const stopPromise = runtime.gracefulStop(1_000);
      expect(port.terminate).not.toHaveBeenCalled();

      runtime.suspend();
      await stopPromise;
      expect(port.terminate).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to terminating on gracefulStop timeout and waits for both old and new workers when shutdown overlaps acquire", async () => {
    vi.useFakeTimers();
    try {
      const terminated: number[] = [];
      const ackListeners = new Map<number, Set<(ev: MessageEvent) => void>>();
      let nextWorkerId = 0;

      class MultiFakeWorker {
        readonly id = ++nextWorkerId;
        postMessage = vi.fn();
        terminate = vi.fn(() => {
          terminated.push(this.id);
        });
        addEventListener(_type: string, listener: (ev: MessageEvent) => void) {
          let set = ackListeners.get(this.id);
          if (!set) {
            set = new Set();
            ackListeners.set(this.id, set);
          }
          set.add(listener);
        }
        removeEventListener(_type: string, listener: (ev: MessageEvent) => void) {
          ackListeners.get(this.id)?.delete(listener);
        }
        onerror: ((event: ErrorEvent) => void) | null = null;
      }

      const emitFor = (id: number, data: unknown) => {
        for (const fn of [...(ackListeners.get(id) ?? [])]) {
          fn({ data } as MessageEvent);
        }
      };

      vi.stubGlobal("Worker", MultiFakeWorker);
      const { runtime, transport } = createIsolatedTransport();

      const firstBoot = transport.connect();
      emitFor(1, { type: READY_SIGNAL });
      await firstBoot;

      const stopFirst = runtime.gracefulStop(500);
      const secondBoot = transport.connect();
      emitFor(2, { type: READY_SIGNAL });
      await secondBoot;

      const shutdownPromise = runtime.shutdown(1_000);
      emitFor(2, { type: SHUTDOWN_ACK_SIGNAL });
      await Promise.resolve();
      await Promise.resolve();
      expect(terminated).toEqual([]);

      await vi.advanceTimersByTimeAsync(500);
      await Promise.all([stopFirst, shutdownPromise]);
      expect(terminated).toEqual([1, 2]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gracefully shuts down on ack and never resurrects a new worker on subsequent acquire", async () => {
    const { runtime, transport, port, createdCount } = await connectTransport();
    const onClosed = vi.fn();
    transport.onClosed(onClosed);

    port.postMessage.mockImplementation((msg: { type?: string }) => {
      if (msg?.type === SHUTDOWN_SIGNAL) {
        queueMicrotask(() => port.emit({ type: SHUTDOWN_ACK_SIGNAL }));
      }
    });

    await runtime.shutdown(1_000);
    expect(port.postMessage).toHaveBeenCalledWith({ type: SHUTDOWN_SIGNAL });
    expect(port.terminate).toHaveBeenCalledTimes(1);
    expect(onClosed).toHaveBeenCalledTimes(1);

    await expect(transport.connect()).rejects.toThrow("spherse runtime worker shut down");
    transport.send({ type: "ping" });
    expect(createdCount()).toBe(1);
  });

  it("force-terminates worker when shutdown ack times out and rejects pending boot connect", async () => {
    vi.useFakeTimers();
    try {
      const { port } = installFakeDedicatedWorker();
      const { runtime, transport } = createIsolatedTransport();
      const bootPromise = transport.connect();
      const bootExpect = expect(bootPromise).rejects.toThrow("spherse runtime worker disposed");

      const shutdownPromise = runtime.shutdown(500);
      await vi.advanceTimersByTimeAsync(500);
      await shutdownPromise;
      await bootExpect;
      expect(port.terminate).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects fast on worker init error and resets so retry can connect", async () => {
    const { port } = installFakeDedicatedWorker();
    const { transport } = createIsolatedTransport();

    const firstAttempt = transport.connect();
    port.emit({ type: ERROR_SIGNAL, message: "OPFS unavailable" });
    await expect(firstAttempt).rejects.toThrow("spherse runtime worker init failed: OPFS unavailable");
    expect(port.terminate).toHaveBeenCalledTimes(1);

    const secondAttempt = transport.connect();
    port.emit({ type: READY_SIGNAL });
    await expect(secondAttempt).resolves.toBeUndefined();
  });

  it("returns a rejected promise instead of throwing synchronously when Worker API is missing", async () => {
    vi.stubGlobal("Worker", undefined);
    const { transport } = createIsolatedTransport();

    await expect(transport.connect()).rejects.toThrow("Web Workers are not supported");
  });

  it("notifies closed listeners and resets endpoint on post-boot worker error", async () => {
    const { port, transport } = await connectTransport();
    const onClosed = vi.fn();
    transport.onClosed(onClosed);

    port.triggerError("worker crashed");
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(port.terminate).toHaveBeenCalledTimes(1);

    const second = transport.connect();
    port.emit({ type: READY_SIGNAL });
    await expect(second).resolves.toBeUndefined();
  });

  it("makes concurrent shutdown() calls idempotent", async () => {
    const { port, runtime, transport } = await connectTransport();
    const onClosed = vi.fn();
    transport.onClosed(onClosed);

    const p1 = runtime.shutdown(1_000);
    const p2 = runtime.shutdown(1_000);
    expect(p2).toBe(p1);
    const shutdownFrames = port.postMessage.mock.calls
      .map(([msg]) => msg)
      .filter(
        (msg) =>
          typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === SHUTDOWN_SIGNAL,
      );
    expect(shutdownFrames).toHaveLength(1);

    port.emit({ type: SHUTDOWN_ACK_SIGNAL });
    await Promise.all([p1, p2]);
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(port.terminate).toHaveBeenCalledTimes(1);
  });

  it("rejects on boot timeout and resets state for a subsequent connection", async () => {
    vi.useFakeTimers();
    try {
      const { port } = installFakeDedicatedWorker();
      const { transport } = createIsolatedTransport();

      const first = transport.connect();
      const rejection = expect(first).rejects.toThrow("spherse runtime worker boot timeout");
      await vi.advanceTimersByTimeAsync(20_000);
      await rejection;
      expect(port.terminate).toHaveBeenCalledTimes(1);

      const second = transport.connect();
      port.emit({ type: READY_SIGNAL });
      await expect(second).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("suspends on non-persisted pagehide, notifies closed, blocks acquire until resumed, and triggers onReopen after probe rebuild", async () => {
    const { runtime, transport, port, createdCount } = await connectTransport();
    const onClosed = vi.fn();
    const onReopen = vi.fn();
    transport.onClosed(onClosed);
    transport.onReopen(onReopen);

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    expect(port.terminate).toHaveBeenCalledTimes(1);
    expect(onClosed).toHaveBeenCalledTimes(1);

    await expect(transport.connect()).rejects.toThrow("spherse runtime worker suspended");
    transport.probe();
    expect(createdCount()).toBe(1);

    runtime.resume();
    transport.probe();
    expect(createdCount()).toBe(2);
    port.emit({ type: READY_SIGNAL });
    expect(onReopen).toHaveBeenCalledTimes(1);
  });

  it("probes a healthy worker with ping/pong without resetting, and rebuilds on probe timeout", async () => {
    vi.useFakeTimers();
    try {
      const { port, createdCount } = installFakeDedicatedWorker();
      const runtime = new RuntimeWorker({ probeTimeoutMs: 500 });
      activeRuntimes.push(runtime);
      const transport = new RpcWorkerTransport(runtime);
      const onClosed = vi.fn();
      const onReopen = vi.fn();
      transport.onClosed(onClosed);
      transport.onReopen(onReopen);

      const first = transport.connect();
      port.emit({ type: READY_SIGNAL });
      await first;
      expect(onReopen).not.toHaveBeenCalled();

      port.postMessage.mockImplementationOnce((msg: { type?: string; id?: number }) => {
        if (msg?.type === PING_SIGNAL) {
          port.emit({ type: PONG_SIGNAL, id: msg.id });
        }
      });
      transport.probe();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(createdCount()).toBe(1);
      expect(onClosed).not.toHaveBeenCalled();
      expect(onReopen).not.toHaveBeenCalled();

      transport.probe();
      transport.probe();
      const pingCalls = port.postMessage.mock.calls.filter(
        ([msg]) => typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === PING_SIGNAL,
      );
      expect(pingCalls).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(500);
      expect(onClosed).toHaveBeenCalledTimes(1);
      expect(port.terminate).toHaveBeenCalledTimes(1);
      expect(createdCount()).toBe(2);

      port.emit({ type: READY_SIGNAL });
      expect(onReopen).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("recovers via probe and emits onReopen even after initial cold-boot failure", async () => {
    const { port, createdCount } = installFakeDedicatedWorker();
    const { transport } = createIsolatedTransport();
    const onReopen = vi.fn();
    transport.onReopen(onReopen);

    const first = transport.connect();
    port.emit({ type: ERROR_SIGNAL, message: "cold boot failed" });
    await expect(first).rejects.toThrow("spherse runtime worker init failed: cold boot failed");

    transport.probe();
    expect(createdCount()).toBe(2);
    port.emit({ type: READY_SIGNAL });
    expect(onReopen).toHaveBeenCalledTimes(1);
  });

  it("cancels pending probe timer when shutdown starts and emits closed only once", async () => {
    vi.useFakeTimers();
    try {
      const { port } = installFakeDedicatedWorker();
      const runtime = new RuntimeWorker({ probeTimeoutMs: 200 });
      activeRuntimes.push(runtime);
      const transport = new RpcWorkerTransport(runtime);
      const onClosed = vi.fn();
      const onReopen = vi.fn();
      transport.onClosed(onClosed);
      transport.onReopen(onReopen);

      const first = transport.connect();
      port.emit({ type: READY_SIGNAL });
      await first;

      transport.probe();
      const shutdownPromise = runtime.shutdown(1_000);
      await vi.advanceTimersByTimeAsync(500);
      expect(port.terminate).not.toHaveBeenCalled();
      expect(onClosed).not.toHaveBeenCalled();

      port.emit({ type: SHUTDOWN_ACK_SIGNAL });
      await shutdownPromise;
      expect(port.terminate).toHaveBeenCalledTimes(1);
      expect(onClosed).toHaveBeenCalledTimes(1);
      expect(onReopen).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("coalesces concurrent reconnect() calls without killing a freshly booting worker", async () => {
    const { port, transport, createdCount } = await connectTransport();
    const onReopen = vi.fn();
    transport.onReopen(onReopen);

    const r1 = transport.reconnect();
    const r2 = transport.reconnect();
    expect(r2).toBe(r1);
    expect(createdCount()).toBe(2);
    expect(port.terminate).toHaveBeenCalledTimes(1);

    port.emit({ type: READY_SIGNAL });
    await Promise.all([r1, r2]);
    expect(onReopen).toHaveBeenCalledTimes(1);
  });

  it("resets and rebuilds immediately when probe postMessage throws, and reconnect() reuses the booting worker", async () => {
    const { port, transport, createdCount } = await connectTransport();
    const onClosed = vi.fn();
    const onReopen = vi.fn();
    transport.onClosed(onClosed);
    transport.onReopen(onReopen);

    port.postMessage.mockImplementationOnce(() => {
      throw new Error("port dead");
    });
    transport.probe();
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(port.terminate).toHaveBeenCalledTimes(1);
    expect(createdCount()).toBe(2);

    const reconnectPromise = transport.reconnect();
    expect(createdCount()).toBe(2);
    expect(port.terminate).toHaveBeenCalledTimes(1);

    port.emit({ type: READY_SIGNAL });
    await reconnectPromise;
    expect(onReopen).toHaveBeenCalledTimes(1);
  });

  it("notifies onReopen before resolving queued connect() waiters so resubscribe precedes queued calls", async () => {
    const { port, transport } = await connectTransport();
    const order: string[] = [];

    transport.onReopen(() => {
      order.push("reopen");
      void transport.connect().then(() => {
        order.push("resub");
        transport.send({ type: "sub", id: 1, scope: "chat:p1:a1:s1" });
      });
    });

    const reconnectPromise = transport.reconnect();
    const queuedCall = transport.connect().then(() => {
      order.push("call");
      transport.send({ type: "call", id: 2, method: "chat.send", params: {} });
    });

    port.emit({ type: READY_SIGNAL });
    await Promise.all([reconnectPromise, queuedCall]);

    expect(order).toEqual(["reopen", "resub", "call"]);
    const frames = port.postMessage.mock.calls.map(([msg]) => msg as { type?: string });
    const subIdx = frames.findIndex((f) => f?.type === "sub");
    const callIdx = frames.findIndex((f) => f?.type === "call");
    expect(subIdx).toBeGreaterThanOrEqual(0);
    expect(callIdx).toBeGreaterThan(subIdx);
  });

  it("emits onClosed({ reason: 'closed' }) when reconnect() tears down an active worker and tracks getCloseInfo()", async () => {
    const { port, transport } = await connectTransport();
    const closed: Array<unknown> = [];
    const reopened = vi.fn();
    transport.onClosed((info) => closed.push(info));
    transport.onReopen(reopened);

    expect(transport.getCloseInfo()).toBeNull();
    const reconnecting = transport.reconnect();
    expect(closed).toEqual([{ reason: "closed" }]);
    expect(transport.getCloseInfo()).toEqual({ reason: "closed" });

    port.emit({ type: READY_SIGNAL });
    await reconnecting;
    expect(reopened).toHaveBeenCalledTimes(1);
    expect(transport.getCloseInfo()).toBeNull();
  });

  it("returns false from send() and refuses to post or spawn when worker is not ready, suspended, or shut down", async () => {
    const { port, createdCount } = installFakeDedicatedWorker();
    const { runtime, transport } = createIsolatedTransport();

    expect(transport.send({ type: "ping" })).toBe(false);
    expect(createdCount()).toBe(0);

    const connecting = transport.connect();
    expect(createdCount()).toBe(1);
    expect(transport.send({ type: "ping" })).toBe(false);
    expect(runtime.acquire().send({ type: "ping" })).toBe(false);
    expect(port.postMessage).not.toHaveBeenCalled();

    port.emit({ type: READY_SIGNAL });
    await connecting;
    expect(transport.send({ type: "ping" })).toBe(true);
    expect(port.postMessage).toHaveBeenCalledWith({ type: "ping" });

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    expect(transport.getCloseInfo()).toEqual({ reason: "closed" });
    expect(transport.send({ type: "ping" })).toBe(false);
    expect(createdCount()).toBe(1);

    runtime.resume();
    await runtime.shutdown(100);
    expect(transport.getCloseInfo()).toEqual({ reason: "closed" });
    expect(transport.send({ type: "ping" })).toBe(false);
  });

  it("sets closeInfo to closed when suspend() runs before any worker has booted", () => {
    installFakeDedicatedWorker();
    const { runtime, transport } = createIsolatedTransport();

    expect(transport.getCloseInfo()).toBeNull();
    runtime.suspend();
    expect(transport.getCloseInfo()).toEqual({ reason: "closed" });
  });

  it("treats any valid inbound RPC server frame as liveness proof and cancels the active probe timer", async () => {
    vi.useFakeTimers();
    try {
      const { port, createdCount } = installFakeDedicatedWorker();
      const runtime = new RuntimeWorker({ probeTimeoutMs: 500 });
      activeRuntimes.push(runtime);
      const transport = new RpcWorkerTransport(runtime);
      const onClosed = vi.fn();
      const frames: unknown[] = [];
      transport.onClosed(onClosed);
      transport.onFrame((frame) => frames.push(frame));

      const connecting = transport.connect();
      port.emit({ type: READY_SIGNAL });
      await connecting;

      transport.probe();
      port.emit(
        JSON.stringify({
          type: "event",
          scope: "chat:p1:a1:s1",
          event: "assistant_delta",
          payload: { text: "hello" },
          ts: 1,
        }),
      );

      await vi.advanceTimersByTimeAsync(1_000);
      expect(port.terminate).not.toHaveBeenCalled();
      expect(onClosed).not.toHaveBeenCalled();
      expect(createdCount()).toBe(1);
      expect(frames).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resets endpoint immediately on unsolicited CLOSED_SIGNAL or SHUTDOWN_ACK_SIGNAL without auto-recreating, and avoids double onClosed during shutdown", async () => {
    const { port, transport, createdCount } = await connectTransport();
    const onClosed = vi.fn();
    transport.onClosed(onClosed);

    port.emit({ type: CLOSED_SIGNAL, reason: "lock-stolen" });
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(port.terminate).toHaveBeenCalledTimes(1);
    expect(createdCount()).toBe(1);
    expect(transport.getCloseInfo()).toEqual({ reason: "closed" });

    const reboot = transport.connect();
    expect(createdCount()).toBe(2);
    port.emit({ type: READY_SIGNAL });
    await expect(reboot).resolves.toBeUndefined();

    port.emit({ type: SHUTDOWN_ACK_SIGNAL });
    expect(onClosed).toHaveBeenCalledTimes(2);
    expect(port.terminate).toHaveBeenCalledTimes(2);
    expect(createdCount()).toBe(2);

    const bootAttempt = transport.connect();
    port.emit({ type: CLOSED_SIGNAL, reason: "lock-stolen" });
    await expect(bootAttempt).rejects.toThrow("spherse runtime worker closed: lock-stolen");

    const thirdBoot = transport.connect();
    port.emit({ type: READY_SIGNAL });
    await thirdBoot;

    const { runtime: shutdownRuntime, transport: shutdownTransport, port: shutdownPort } = await connectTransport();
    const shutdownClosed = vi.fn();
    shutdownTransport.onClosed(shutdownClosed);
    const shuttingDown = shutdownRuntime.shutdown(1_000);
    shutdownPort.emit({ type: CLOSED_SIGNAL, reason: "lock-stolen" });
    shutdownPort.emit({ type: SHUTDOWN_ACK_SIGNAL });
    await shuttingDown;
    expect(shutdownClosed).toHaveBeenCalledTimes(1);
  });

  it("probes stalled foreground requests, keeps alive workers running on pong, and stops probing when idle or closed", async () => {
    vi.useFakeTimers();
    try {
      const { port, createdCount } = installFakeDedicatedWorker();
      const runtime = new RuntimeWorker({ probeTimeoutMs: 500, stallProbeDelayMs: 400 });
      activeRuntimes.push(runtime);
      const transport = new RpcWorkerTransport(runtime);
      const onClosed = vi.fn();
      transport.onClosed(onClosed);

      const boot = transport.connect();
      port.emit({ type: READY_SIGNAL });
      await boot;

      await vi.advanceTimersByTimeAsync(2_000);
      expect(port.postMessage).not.toHaveBeenCalled();

      port.postMessage.mockImplementation((msg: { type?: string; id?: number }) => {
        if (msg?.type === PING_SIGNAL) {
          port.emit({ type: PONG_SIGNAL, id: msg.id });
        }
      });

      transport.send({ type: "call", id: 1, method: "content.list", params: {} });
      transport.send({ type: "call", id: 1, method: "content.list", params: {} });

      await vi.advanceTimersByTimeAsync(400);
      const pingsAfterFirst = port.postMessage.mock.calls.filter(
        ([msg]) => typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === PING_SIGNAL,
      );
      expect(pingsAfterFirst).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(400);
      const pingsAfterSecond = port.postMessage.mock.calls.filter(
        ([msg]) => typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === PING_SIGNAL,
      );
      expect(pingsAfterSecond).toHaveLength(2);
      expect(onClosed).not.toHaveBeenCalled();
      expect(createdCount()).toBe(1);

      port.emit(JSON.stringify({ type: "result", id: 1, ok: true, data: [] }));
      await vi.advanceTimersByTimeAsync(400);
      const pingsWhileOneRemains = port.postMessage.mock.calls.filter(
        ([msg]) => typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === PING_SIGNAL,
      );
      expect(pingsWhileOneRemains).toHaveLength(3);

      port.emit(JSON.stringify({ type: "result", id: 1, ok: true, data: [] }));
      await vi.advanceTimersByTimeAsync(2_000);
      const pingsWhenIdle = port.postMessage.mock.calls.filter(
        ([msg]) => typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === PING_SIGNAL,
      );
      expect(pingsWhenIdle).toHaveLength(3);

      transport.send({ type: "call", id: 2, method: "content.read", params: {} });
      transport.send({ type: "close" });
      await vi.advanceTimersByTimeAsync(2_000);
      const pingsAfterClose = port.postMessage.mock.calls.filter(
        ([msg]) => typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === PING_SIGNAL,
      );
      expect(pingsAfterClose).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("detects a silently dead or frozen worker during foreground requests and automatically rebuilds it", async () => {
    vi.useFakeTimers();
    try {
      const { port, createdCount } = installFakeDedicatedWorker();
      const runtime = new RuntimeWorker({ probeTimeoutMs: 500, stallProbeDelayMs: 400 });
      activeRuntimes.push(runtime);
      const transport = new RpcWorkerTransport(runtime);
      const onClosed = vi.fn();
      const onReopen = vi.fn();
      transport.onClosed(onClosed);
      transport.onReopen(onReopen);

      const boot = transport.connect();
      port.emit({ type: READY_SIGNAL });
      await boot;

      transport.send({ type: "sub", id: 10, scope: "chat:p1:a1:s1" });
      await vi.advanceTimersByTimeAsync(399);
      expect(onClosed).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      const pings = port.postMessage.mock.calls.filter(
        ([msg]) => typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === PING_SIGNAL,
      );
      expect(pings).toHaveLength(1);
      expect(onClosed).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(500);
      expect(onClosed).toHaveBeenCalledTimes(1);
      expect(port.terminate).toHaveBeenCalledTimes(1);
      expect(createdCount()).toBe(2);

      port.emit({ type: READY_SIGNAL });
      expect(onReopen).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles worker binary preview/export requests, keeps stall probe armed across RPC close, and rejects on worker reset", async () => {
    vi.useFakeTimers();
    try {
      const { port, createdCount } = installFakeDedicatedWorker();
      const runtime = new RuntimeWorker({ probeTimeoutMs: 500, stallProbeDelayMs: 400 });
      activeRuntimes.push(runtime);
      const transport = new RpcWorkerTransport(runtime);
      const frames: unknown[] = [];
      transport.onFrame((frame) => frames.push(frame));

      const boot = transport.connect();
      port.emit({ type: READY_SIGNAL });
      await boot;

      const previewReq = runtime.readPreviewResource("p1", "cards/demo.html", { urlEncoded: true });
      await vi.advanceTimersByTimeAsync(0);
      const binCall = port.postMessage.mock.calls.find(
        ([msg]) => typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === "spherse-worker-bin-req",
      )?.[0] as { id: number; op: string; projectId: string; relPath: string } | undefined;
      expect(binCall).toMatchObject({ op: "preview", projectId: "p1", relPath: "cards/demo.html" });

      const body = new TextEncoder().encode("<h1>ok</h1>").buffer;
      port.emit({
        type: "spherse-worker-bin-res",
        id: binCall!.id,
        ok: true,
        preview: { status: 200, contentType: "text/html", headers: { "Content-Type": "text/html" }, body },
      });
      const previewRes = await previewReq;
      expect(previewRes.status).toBe(200);
      expect(new TextDecoder().decode(previewRes.body)).toBe("<h1>ok</h1>");
      expect(frames).toEqual([]);

      const stalledExport = runtime.exportProjectZip("p1", "template");
      const stalledOutcome = stalledExport.then(
        () => "resolved",
        (err: Error) => err.message,
      );
      await vi.advanceTimersByTimeAsync(0);

      transport.send({ type: "close" });
      await vi.advanceTimersByTimeAsync(400);
      const pings = port.postMessage.mock.calls.filter(
        ([msg]) => typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === PING_SIGNAL,
      );
      expect(pings).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(500);
      expect(await stalledOutcome).toContain("spherse runtime worker closed");
      expect(createdCount()).toBe(2);

      port.emit({ type: READY_SIGNAL });
      const errReq = runtime.readPreviewResource("p1", "a.html");
      await vi.advanceTimersByTimeAsync(0);
      const errCall = port.postMessage.mock.calls.at(-1)?.[0] as { id: number };
      port.emit({ type: "spherse-worker-bin-res", id: errCall.id, ok: false, error: "preview boom" });
      await expect(errReq).rejects.toThrow("preview boom");

      port.postMessage.mockImplementationOnce(() => {
        throw new Error("sync post fail");
      });
      await expect(runtime.exportProjectZip("p1")).rejects.toThrow("sync post fail");
      const pingsBeforeIdle = port.postMessage.mock.calls.filter(
        ([msg]) => typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === PING_SIGNAL,
      ).length;
      await vi.advanceTimersByTimeAsync(1_000);
      const pingsAfterIdle = port.postMessage.mock.calls.filter(
        ([msg]) => typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === PING_SIGNAL,
      ).length;
      expect(pingsAfterIdle).toBe(pingsBeforeIdle);

      runtime.suspend();
      await expect(runtime.readPreviewResource("p1", "a.html")).rejects.toThrow(/suspended/);
      expect(createdCount()).toBe(2);

      runtime.resume();
      await runtime.shutdown(100);
      await expect(runtime.exportProjectZip("p1")).rejects.toThrow(/shut down/);
      expect(createdCount()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
