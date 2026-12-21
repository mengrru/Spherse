import { afterEach, describe, expect, it, vi } from "vitest";
import { RpcWorkerTransport, RuntimeWorker } from "../client/runtime-transport.js";

const READY_SIGNAL = "spherse-worker-ready";
const ERROR_SIGNAL = "spherse-worker-error";
const SHUTDOWN_SIGNAL = "spherse-worker-shutdown";
const SHUTDOWN_ACK_SIGNAL = "spherse-worker-shutdown-ack";
const PING_SIGNAL = "spherse-worker-ping";
const PONG_SIGNAL = "spherse-worker-pong";

interface FakePort {
  postMessage: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
  emit(data: unknown): void;
  emitAt(workerIndex: number, data: unknown): void;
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
  const workerListeners: Array<Set<(ev: MessageEvent) => void>> = [];
  let activeListeners = new Set<(ev: MessageEvent) => void>();
  let onerror: ((event: ErrorEvent) => void) | null = null;
  const postMessage = vi.fn();
  const terminate = vi.fn();

  class FakeWorker {
    private readonly listeners = new Set<(ev: MessageEvent) => void>();
    constructor() {
      count += 1;
      workerListeners.push(this.listeners);
      activeListeners = this.listeners;
    }
    postMessage = postMessage;
    terminate = terminate;
    addEventListener(_type: string, listener: (ev: MessageEvent) => void) {
      this.listeners.add(listener);
    }
    removeEventListener(_type: string, listener: (ev: MessageEvent) => void) {
      this.listeners.delete(listener);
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
      emitAt: (workerIndex, data) => {
        const listeners = workerListeners[workerIndex];
        if (!listeners) return;
        for (const listener of [...listeners]) listener({ data } as MessageEvent);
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

  it("suspends and terminates the DedicatedWorker on persisted pagehide (bfcache)", async () => {
    const { port } = await connectTransport();

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));

    expect(port.terminate).toHaveBeenCalledTimes(1);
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
      await vi.advanceTimersByTimeAsync(15_000);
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

  it("proxies preview and zip export over the binary worker channel and preserves error names", async () => {
    const { port, runtime, transport } = await connectTransport();
    const frames: unknown[] = [];
    transport.onFrame((frame) => frames.push(frame));

    port.postMessage.mockImplementation((msg: { type?: string; id?: number; op?: string }) => {
      if (msg?.type === "spherse-worker-bin-req" && msg.op === "preview") {
        const body = new TextEncoder().encode("<h1>hi</h1>").buffer;
        port.emit({
          type: "spherse-worker-bin-res",
          id: msg.id,
          ok: true,
          preview: {
            status: 200,
            contentType: "text/html",
            body,
            headers: { "Content-Type": "text/html" },
          },
        });
      } else if (msg?.type === "spherse-worker-bin-req" && msg.op === "export-zip") {
        port.emit({
          type: "spherse-worker-bin-res",
          id: msg.id,
          ok: false,
          error: { message: "corrupted", name: "DataError" },
        });
      }
    });

    const preview = await runtime.readPreviewResource("p1", "panel.html", { urlEncoded: true });
    expect(preview.status).toBe(200);
    expect(new TextDecoder().decode(preview.body)).toBe("<h1>hi</h1>");
    expect(frames).toHaveLength(0);

    await expect(runtime.exportProjectZip("p1")).rejects.toMatchObject({
      name: "DataError",
      message: "corrupted",
    });
  });

  it("times out a stuck binary request without terminating or resetting the worker", async () => {
    vi.useFakeTimers();
    try {
      const { port, createdCount } = installFakeDedicatedWorker();
      const runtime = new RuntimeWorker({ previewTimeoutMs: 250 });
      activeRuntimes.push(runtime);
      const onClosed = vi.fn();
      runtime.onClosed(onClosed);

      const ready = runtime.acquire().ready;
      port.emit({ type: READY_SIGNAL });
      await ready;

      const pending = runtime.readPreviewResource("p1", "slow.html");
      const assertion = expect(pending).rejects.toMatchObject({
        name: "TimeoutError",
        message: "worker binary request timeout",
      });
      await vi.advanceTimersByTimeAsync(300);
      await assertion;

      expect(port.terminate).not.toHaveBeenCalled();
      expect(onClosed).not.toHaveBeenCalled();
      expect(createdCount()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects in-flight binary requests on suspend, dispose, shutdown, and worker error", async () => {
    {
      const { port, runtime } = await connectTransport();
      const pending = runtime.readPreviewResource("p1", "a.html");
      await vi.waitFor(() =>
        expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "spherse-worker-bin-req" })),
      );
      runtime.suspend();
      await expect(pending).rejects.toThrow("spherse runtime worker suspended");
      expect(port.terminate).toHaveBeenCalledTimes(1);
    }
    {
      const { port, runtime } = await connectTransport();
      const pending = runtime.exportProjectZip("p1");
      await vi.waitFor(() =>
        expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "spherse-worker-bin-req" })),
      );
      runtime.dispose();
      await expect(pending).rejects.toThrow("spherse runtime worker disposed");
      expect(port.terminate).toHaveBeenCalledTimes(1);
    }
    {
      const { port, runtime } = await connectTransport();
      const pending = runtime.readPreviewResource("p1", "b.html");
      await vi.waitFor(() =>
        expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "spherse-worker-bin-req" })),
      );
      const shutdownPromise = runtime.shutdown(100);
      await expect(pending).rejects.toThrow("spherse runtime worker shut down");
      port.emit({ type: SHUTDOWN_ACK_SIGNAL });
      await shutdownPromise;
    }
    {
      const { port, runtime } = await connectTransport();
      const pending = runtime.readPreviewResource("p1", "c.html");
      await vi.waitFor(() =>
        expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "spherse-worker-bin-req" })),
      );
      port.triggerError("boom");
      await expect(pending).rejects.toThrow("spherse runtime worker closed");
    }
    {
      const { port, runtime } = await connectTransport();
      const pending = runtime.readPreviewResource("p1", "d.html");
      await vi.waitFor(() =>
        expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "spherse-worker-bin-req" })),
      );
      const stopPromise = runtime.gracefulStop(100);
      await expect(pending).rejects.toThrow("spherse runtime worker stopped");
      port.emit({ type: SHUTDOWN_ACK_SIGNAL });
      await stopPromise;
      expect(port.terminate).toHaveBeenCalledTimes(1);
    }
  });

  it("gracefulStop waits for ack, allows seamless respawn without suspend, and awaits in-flight stops on concurrent calls and shutdown", async () => {
    vi.useFakeTimers();
    try {
      const { port, runtime, transport, createdCount } = await connectTransport();
      const onClosed = vi.fn();
      transport.onClosed(onClosed);

      const stop1 = runtime.gracefulStop(5_000);
      const stop2 = runtime.gracefulStop(5_000);
      expect(onClosed).toHaveBeenCalledTimes(1);
      expect(port.terminate).not.toHaveBeenCalled();

      const respawn = transport.connect();
      expect(createdCount()).toBe(2);
      port.emitAt(1, { type: READY_SIGNAL });
      await expect(respawn).resolves.toBeUndefined();

      let shutdownDone = false;
      const shutdownPromise = runtime.shutdown(5_000).then(() => {
        shutdownDone = true;
      });
      port.emitAt(1, { type: SHUTDOWN_ACK_SIGNAL });
      await Promise.resolve();
      expect(shutdownDone).toBe(false);

      port.emitAt(0, { type: SHUTDOWN_ACK_SIGNAL });
      await Promise.all([stop1, stop2, shutdownPromise]);
      expect(shutdownDone).toBe(true);
      expect(port.terminate).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gracefulStop handles re-entrant suspend inside onClosed without leaking timers or handles", async () => {
    const { port, runtime, transport } = await connectTransport();
    transport.onClosed(() => {
      runtime.suspend();
    });

    await runtime.gracefulStop(5_000);
    expect(port.terminate).toHaveBeenCalledTimes(1);
  });

  it("emits onReopen and allows probe recovery when suspended before the first cold boot", async () => {
    const { port, createdCount } = installFakeDedicatedWorker();
    const { runtime, transport } = createIsolatedTransport();
    const onReopen = vi.fn();
    transport.onReopen(onReopen);

    runtime.suspend();
    await expect(transport.connect()).rejects.toThrow("spherse runtime worker suspended");
    expect(createdCount()).toBe(0);

    runtime.resume();
    runtime.probe();
    expect(createdCount()).toBe(1);
    port.emit({ type: READY_SIGNAL });
    await vi.waitFor(() => expect(onReopen).toHaveBeenCalledTimes(1));
  });

  it("gracefulStop force-terminates on timeout, handles synchronous postMessage throw cleanly, and no-ops when idle", async () => {
    const { runtime, transport } = createIsolatedTransport();
    const onClosed = vi.fn();
    transport.onClosed(onClosed);
    await runtime.gracefulStop(100);
    expect(onClosed).not.toHaveBeenCalled();

    vi.useFakeTimers();
    try {
      const { port, runtime: r2 } = await connectTransport();
      const timedStop = r2.gracefulStop(200);
      await vi.advanceTimersByTimeAsync(200);
      await timedStop;
      expect(port.terminate).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }

    const { port: p3, runtime: r3 } = await connectTransport();
    p3.postMessage.mockImplementationOnce(() => {
      throw new Error("port closed");
    });
    await r3.gracefulStop(200);
    expect(p3.terminate).toHaveBeenCalledTimes(1);
  });
});
