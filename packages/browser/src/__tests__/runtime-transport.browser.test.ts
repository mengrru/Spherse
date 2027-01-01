import { afterEach, describe, expect, it, vi } from "vitest";
import { RpcWorkerTransport, RuntimeWorker } from "../client/runtime-transport.js";

const CTRL_READY = { ch: "ctrl", kind: "ready" } as const;
const CTRL_SHUTDOWN = { ch: "ctrl", kind: "shutdown" } as const;
const CTRL_SHUTDOWN_ACK = { ch: "ctrl", kind: "shutdown-ack" } as const;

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
  expect(runtime.getPhase()).toBe("booting");
  port.emit(CTRL_READY);
  await connected;
  expect(runtime.getPhase()).toBe("ready");
  return { runtime, transport, port, createdCount };
}

describe("RpcWorkerTransport lifecycle and shutdown", () => {
  afterEach(() => {
    for (const runtime of activeRuntimes.splice(0)) runtime.dispose();
    vi.unstubAllGlobals();
  });

  it("always uses DedicatedWorker even when SharedWorker exists and wraps RPC frames in { ch: 'rpc' }", async () => {
    const sharedCtor = vi.fn();
    vi.stubGlobal("SharedWorker", sharedCtor);
    const { port, transport } = await connectTransport();

    transport.send({ type: "ping" });
    expect(sharedCtor).not.toHaveBeenCalled();
    expect(port.postMessage).toHaveBeenCalledWith({ ch: "rpc", frame: { type: "ping" } });
  });

  it("does not implicitly terminate the DedicatedWorker on pagehide", async () => {
    const { port } = await connectTransport();

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));

    expect(port.terminate).not.toHaveBeenCalled();
  });

  it("terminates the DedicatedWorker on explicit suspend()", async () => {
    const { runtime, port } = await connectTransport();

    runtime.suspend();

    expect(runtime.getPhase()).toBe("suspended");
    expect(port.terminate).toHaveBeenCalledTimes(1);
  });

  it("gracefully shuts down on ack and never resurrects a new worker on subsequent acquire", async () => {
    const { runtime, transport, port, createdCount } = await connectTransport();
    const onClosed = vi.fn();
    transport.onClosed(onClosed);

    port.postMessage.mockImplementation((msg: { ch?: string; kind?: string }) => {
      if (msg?.ch === "ctrl" && msg.kind === "shutdown") {
        queueMicrotask(() => port.emit(CTRL_SHUTDOWN_ACK));
      }
    });

    await runtime.shutdown(1_000);
    expect(runtime.getPhase()).toBe("dead");
    expect(port.postMessage).toHaveBeenCalledWith(CTRL_SHUTDOWN);
    expect(port.terminate).toHaveBeenCalledTimes(1);
    expect(onClosed).toHaveBeenCalledTimes(1);

    await expect(transport.connect()).rejects.toThrow("spherse runtime worker shut down");
    transport.send({ type: "ping" });
    expect(createdCount()).toBe(1);
  });

  it("rejects pending boot immediately on shutdown and force-terminates worker on ack timeout", async () => {
    vi.useFakeTimers();
    try {
      const { port } = installFakeDedicatedWorker();
      const { runtime, transport } = createIsolatedTransport();
      const bootPromise = transport.connect();
      const bootExpect = expect(bootPromise).rejects.toThrow("spherse runtime worker shut down");

      const shutdownPromise = runtime.shutdown(500);
      expect(runtime.getPhase()).toBe("stopping");
      await bootExpect;
      await vi.advanceTimersByTimeAsync(500);
      await shutdownPromise;
      expect(runtime.getPhase()).toBe("dead");
      expect(port.terminate).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects fast on worker init error and resets so retry can connect", async () => {
    const { port } = installFakeDedicatedWorker();
    const { runtime, transport } = createIsolatedTransport();

    const firstAttempt = transport.connect();
    port.emit({ ch: "ctrl", kind: "error", message: "OPFS unavailable" });
    await expect(firstAttempt).rejects.toThrow("spherse runtime worker init failed: OPFS unavailable");
    expect(runtime.getPhase()).toBe("idle");
    expect(port.terminate).toHaveBeenCalledTimes(1);

    const secondAttempt = transport.connect();
    port.emit(CTRL_READY);
    await expect(secondAttempt).resolves.toBeUndefined();
  });

  it("returns a rejected promise instead of throwing synchronously when Worker API is missing", async () => {
    vi.stubGlobal("Worker", undefined);
    const { transport } = createIsolatedTransport();

    await expect(transport.connect()).rejects.toThrow("Web Workers are not supported");
  });

  it("notifies closed listeners and resets endpoint on post-boot worker error", async () => {
    const { port, runtime, transport } = await connectTransport();
    const onClosed = vi.fn();
    transport.onClosed(onClosed);

    port.triggerError("worker crashed");
    expect(runtime.getPhase()).toBe("idle");
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(port.terminate).toHaveBeenCalledTimes(1);

    const second = transport.connect();
    port.emit(CTRL_READY);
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
          typeof msg === "object" &&
          msg !== null &&
          (msg as { ch?: unknown; kind?: unknown }).ch === "ctrl" &&
          (msg as { ch?: unknown; kind?: unknown }).kind === "shutdown",
      );
    expect(shutdownFrames).toHaveLength(1);

    port.emit(CTRL_SHUTDOWN_ACK);
    await Promise.all([p1, p2]);
    expect(runtime.shutdown(1_000)).toBe(p1);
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
      port.emit(CTRL_READY);
      await expect(second).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("suspends on explicit suspend(), notifies closed, blocks acquire until resumed, and triggers onReopen after probe rebuild", async () => {
    const { runtime, transport, port, createdCount } = await connectTransport();
    const onClosed = vi.fn();
    const onReopen = vi.fn();
    transport.onClosed(onClosed);
    transport.onReopen(onReopen);

    runtime.suspend();
    expect(port.terminate).toHaveBeenCalledTimes(1);
    expect(onClosed).toHaveBeenCalledTimes(1);

    await expect(transport.connect()).rejects.toThrow("spherse runtime worker suspended");
    transport.probe();
    expect(createdCount()).toBe(1);

    runtime.resume();
    expect(runtime.getPhase()).toBe("idle");
    transport.probe();
    expect(createdCount()).toBe(2);
    port.emit(CTRL_READY);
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
      port.emit(CTRL_READY);
      await first;
      expect(onReopen).not.toHaveBeenCalled();

      port.postMessage.mockImplementationOnce((msg: { ch?: string; kind?: string; id?: number }) => {
        if (msg?.ch === "ctrl" && msg.kind === "ping" && typeof msg.id === "number") {
          port.emit({ ch: "ctrl", kind: "pong", id: msg.id });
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
        ([msg]) =>
          typeof msg === "object" &&
          msg !== null &&
          (msg as { ch?: unknown; kind?: unknown }).ch === "ctrl" &&
          (msg as { ch?: unknown; kind?: unknown }).kind === "ping",
      );
      expect(pingCalls).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(500);
      expect(onClosed).toHaveBeenCalledTimes(1);
      expect(port.terminate).toHaveBeenCalledTimes(1);
      expect(createdCount()).toBe(2);

      port.emit(CTRL_READY);
      expect(onReopen).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not respawn when onClosed calls dispose() during probe timeout or reconnect", async () => {
    vi.useFakeTimers();
    try {
      const { port, createdCount } = installFakeDedicatedWorker();
      const runtime = new RuntimeWorker({ probeTimeoutMs: 200 });
      activeRuntimes.push(runtime);
      const transport = new RpcWorkerTransport(runtime);
      const ready = transport.connect();
      port.emit(CTRL_READY);
      await ready;

      transport.onClosed(() => {
        runtime.dispose();
      });
      transport.probe();
      await vi.advanceTimersByTimeAsync(200);
      expect(createdCount()).toBe(1);
      expect(runtime.getPhase()).toBe("idle");
    } finally {
      vi.useRealTimers();
    }

    const { port: p2, createdCount: count2 } = installFakeDedicatedWorker();
    const { runtime: r2, transport: t2 } = createIsolatedTransport();
    const ready2 = t2.connect();
    p2.emit(CTRL_READY);
    await ready2;
    t2.onClosed(() => {
      r2.dispose();
    });
    await expect(t2.reconnect()).rejects.toThrow("spherse runtime worker disposed");
    expect(count2()).toBe(1);
  });

  it("recovers via probe and emits onReopen even after initial cold-boot failure", async () => {
    const { port, createdCount } = installFakeDedicatedWorker();
    const { transport } = createIsolatedTransport();
    const onReopen = vi.fn();
    transport.onReopen(onReopen);

    const first = transport.connect();
    port.emit({ ch: "ctrl", kind: "error", message: "cold boot failed" });
    await expect(first).rejects.toThrow("spherse runtime worker init failed: cold boot failed");

    transport.probe();
    expect(createdCount()).toBe(2);
    port.emit(CTRL_READY);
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
      port.emit(CTRL_READY);
      await first;

      transport.probe();
      const shutdownPromise = runtime.shutdown(1_000);
      await vi.advanceTimersByTimeAsync(500);
      expect(port.terminate).not.toHaveBeenCalled();
      expect(onClosed).not.toHaveBeenCalled();

      port.emit(CTRL_SHUTDOWN_ACK);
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

    port.emit(CTRL_READY);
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

    port.emit(CTRL_READY);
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

    port.emit(CTRL_READY);
    await Promise.all([reconnectPromise, queuedCall]);

    expect(order).toEqual(["reopen", "resub", "call"]);
    const frames = port.postMessage.mock.calls.map(
      ([msg]) => (msg as { ch?: string; frame?: { type?: string } })?.frame,
    );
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

    port.emit(CTRL_READY);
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

    port.emit(CTRL_READY);
    await connecting;
    expect(transport.send({ type: "ping" })).toBe(true);
    expect(port.postMessage).toHaveBeenCalledWith({ ch: "rpc", frame: { type: "ping" } });

    runtime.suspend();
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
      port.emit(CTRL_READY);
      await connecting;

      transport.probe();
      port.emit({
        ch: "rpc",
        frame: JSON.stringify({
          type: "event",
          scope: "chat:p1:a1:s1",
          event: "assistant_delta",
          payload: { text: "hello" },
          ts: 1,
        }),
      });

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

    port.postMessage.mockImplementation((msg: { ch?: string; id?: number; op?: string }) => {
      if (msg?.ch === "bin" && msg.op === "preview") {
        const body = new TextEncoder().encode("<h1>hi</h1>").buffer;
        port.emit({
          ch: "bin",
          id: msg.id,
          ok: true,
          preview: {
            status: 200,
            contentType: "text/html",
            body,
            headers: { "Content-Type": "text/html" },
          },
        });
      } else if (msg?.ch === "bin" && msg.op === "export-zip") {
        port.emit({
          ch: "bin",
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
      port.emit(CTRL_READY);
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

  it("rejects in-flight binary requests on suspend, dispose, shutdown, gracefulStop, and worker error", async () => {
    {
      const { port, runtime } = await connectTransport();
      const pending = runtime.readPreviewResource("p1", "a.html");
      await vi.waitFor(() =>
        expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ ch: "bin", op: "preview" })),
      );
      runtime.suspend();
      await expect(pending).rejects.toThrow("spherse runtime worker suspended");
      expect(port.terminate).toHaveBeenCalledTimes(1);
    }
    {
      const { port, runtime } = await connectTransport();
      const pending = runtime.exportProjectZip("p1");
      await vi.waitFor(() =>
        expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ ch: "bin", op: "export-zip" })),
      );
      runtime.dispose();
      await expect(pending).rejects.toThrow("spherse runtime worker disposed");
      expect(port.terminate).toHaveBeenCalledTimes(1);
    }
    {
      const { port, runtime } = await connectTransport();
      const pending = runtime.readPreviewResource("p1", "b.html");
      await vi.waitFor(() =>
        expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ ch: "bin", op: "preview" })),
      );
      const shutdownPromise = runtime.shutdown(100);
      await expect(pending).rejects.toThrow("spherse runtime worker shut down");
      port.emit(CTRL_SHUTDOWN_ACK);
      await shutdownPromise;
    }
    {
      const { port, runtime } = await connectTransport();
      const pending = runtime.readPreviewResource("p1", "c.html");
      await vi.waitFor(() =>
        expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ ch: "bin", op: "preview" })),
      );
      port.triggerError("boom");
      await expect(pending).rejects.toThrow("spherse runtime worker closed");
    }
    {
      const { port, runtime } = await connectTransport();
      const pending = runtime.readPreviewResource("p1", "d.html");
      await vi.waitFor(() =>
        expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ ch: "bin", op: "preview" })),
      );
      const stopPromise = runtime.gracefulStop(100);
      await expect(pending).rejects.toThrow("spherse runtime worker stopped");
      port.emit(CTRL_SHUTDOWN_ACK);
      await stopPromise;
      expect(port.terminate).toHaveBeenCalledTimes(1);
    }
  });

  it("serializes respawn after gracefulStop drains (single live worker) and deduplicates concurrent connect/reconnect", async () => {
    vi.useFakeTimers();
    try {
      const { port, runtime, transport, createdCount } = await connectTransport();
      const onClosed = vi.fn();
      const onReopen = vi.fn();
      transport.onClosed(onClosed);
      transport.onReopen(onReopen);

      const stop1 = runtime.gracefulStop(5_000);
      const stop2 = runtime.gracefulStop(5_000);
      expect(stop2).toBe(stop1);
      expect(runtime.getPhase()).toBe("stopping");
      expect(onClosed).toHaveBeenCalledTimes(1);
      expect(port.terminate).not.toHaveBeenCalled();

      const respawn1 = transport.connect();
      const respawn2 = transport.reconnect();
      expect(respawn2).toBe(respawn1);
      expect(createdCount()).toBe(1);

      port.emitAt(0, CTRL_SHUTDOWN_ACK);
      await Promise.all([stop1, stop2]);
      expect(port.terminate).toHaveBeenCalledTimes(1);
      expect(createdCount()).toBe(2);
      expect(runtime.getPhase()).toBe("booting");

      port.emitAt(1, CTRL_READY);
      await Promise.all([respawn1, respawn2]);
      expect(runtime.getPhase()).toBe("ready");
      expect(onReopen).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("upgrades stopping(idle) to dead on shutdown() without double onClosed, tightening timeout and rejecting queued respawns", async () => {
    vi.useFakeTimers();
    try {
      const { port, runtime, transport, createdCount } = await connectTransport();
      const onClosed = vi.fn();
      transport.onClosed(onClosed);

      const stopPromise = runtime.gracefulStop(5_000);
      expect(onClosed).toHaveBeenCalledTimes(1);
      const queuedConnect = transport.connect();
      const queuedExpect = expect(queuedConnect).rejects.toThrow("spherse runtime worker shut down");

      const shutdownPromise = runtime.shutdown(200);
      expect(shutdownPromise).toBe(stopPromise);
      await queuedExpect;

      await vi.advanceTimersByTimeAsync(200);
      await shutdownPromise;
      expect(runtime.getPhase()).toBe("dead");
      expect(port.terminate).toHaveBeenCalledTimes(1);
      expect(createdCount()).toBe(1);
      expect(onClosed).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects queued respawns and drops queued probe without spawning a zombie worker when dispose() interrupts stopping", async () => {
    vi.useFakeTimers();
    try {
      const { port, runtime, transport, createdCount } = await connectTransport();
      const stopPromise = runtime.gracefulStop(5_000);
      const queuedConnect = transport.connect();
      const queuedExpect = expect(queuedConnect).rejects.toThrow("spherse runtime worker disposed");
      transport.probe();

      runtime.dispose();
      await stopPromise;
      await queuedExpect;
      await Promise.resolve();
      expect(runtime.getPhase()).toBe("idle");
      expect(port.terminate).toHaveBeenCalledTimes(1);
      expect(createdCount()).toBe(1);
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
    expect(runtime.getPhase()).toBe("suspended");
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
    port.emit(CTRL_READY);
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
      expect(r2.getPhase()).toBe("idle");
      expect(port.terminate).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }

    const { port: p3, runtime: r3 } = await connectTransport();
    p3.postMessage.mockImplementationOnce(() => {
      throw new Error("port closed");
    });
    await r3.gracefulStop(200);
    expect(r3.getPhase()).toBe("idle");
    expect(p3.terminate).toHaveBeenCalledTimes(1);
  });

  it("does not allow gracefulStop() to shorten an active shutdown() timeout window", async () => {
    vi.useFakeTimers();
    try {
      const { port, runtime } = await connectTransport();
      const shutdownPromise = runtime.shutdown(3_000);
      const gracefulPromise = runtime.gracefulStop(200);
      expect(gracefulPromise).toBe(shutdownPromise);

      await vi.advanceTimersByTimeAsync(1_500);
      expect(port.terminate).not.toHaveBeenCalled();
      expect(runtime.getPhase()).toBe("stopping");

      port.emit(CTRL_SHUTDOWN_ACK);
      await shutdownPromise;
      expect(runtime.getPhase()).toBe("dead");
      expect(port.terminate).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("respawns worker and emits onReopen when probe() is called during gracefulStop and drain completes", async () => {
    vi.useFakeTimers();
    try {
      const { port, runtime, transport, createdCount } = await connectTransport();
      const onReopen = vi.fn();
      transport.onReopen(onReopen);

      const stopPromise = runtime.gracefulStop(2_000);
      transport.probe();
      expect(createdCount()).toBe(1);

      port.emitAt(0, CTRL_SHUTDOWN_ACK);
      await stopPromise;
      expect(createdCount()).toBe(2);
      expect(runtime.getPhase()).toBe("booting");

      port.emitAt(1, CTRL_READY);
      expect(runtime.getPhase()).toBe("ready");
      expect(onReopen).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles gracefulStop() during booting and finishes stopping immediately on worker onerror", async () => {
    vi.useFakeTimers();
    try {
      const { port } = installFakeDedicatedWorker();
      const { runtime, transport } = createIsolatedTransport();
      const onClosed = vi.fn();
      transport.onClosed(onClosed);

      const bootPromise = transport.connect();
      const bootExpect = expect(bootPromise).rejects.toThrow("spherse runtime worker stopped");
      const stopPromise = runtime.gracefulStop(5_000);
      await bootExpect;
      expect(runtime.getPhase()).toBe("stopping");
      expect(onClosed).toHaveBeenCalledTimes(1);

      port.triggerError("worker crashed while stopping");
      await stopPromise;
      expect(runtime.getPhase()).toBe("idle");
      expect(port.terminate).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects binary requests fast when endpoint disappears right after ensureReady or when postMessage throws", async () => {
    {
      const { port } = installFakeDedicatedWorker();
      const { runtime, transport } = createIsolatedTransport();
      const first = transport.connect();
      port.emit(CTRL_READY);
      await first;

      const r1 = transport.reconnect();
      transport.onReopen(() => {
        runtime.suspend();
      });
      const pending = runtime.readPreviewResource("p1", "panel.html");
      port.emit(CTRL_READY);
      await r1;
      await expect(pending).rejects.toThrow("spherse runtime worker unavailable");
    }
    {
      const { port, runtime } = await connectTransport();
      port.postMessage.mockImplementationOnce(() => {
        throw new Error("bin post failed");
      });
      await expect(runtime.readPreviewResource("p1", "fail.html")).rejects.toThrow("bin post failed");
    }
    {
      const { port, runtime } = await connectTransport();
      port.postMessage.mockImplementationOnce(() => {
        runtime.suspend();
        throw new Error("post threw after suspend");
      });
      await expect(runtime.readPreviewResource("p1", "reentrant.html")).rejects.toThrow(
        "spherse runtime worker suspended",
      );
    }
  });

  it("rejects exportProjectZip responses with empty filename or truncated ZIP body", async () => {
    const { port, runtime } = await connectTransport();
    const sentExports = () =>
      port.postMessage.mock.calls
        .map((call) => call[0] as { op?: string; id?: number })
        .filter((m) => m.op === "export-zip");

    const emptyNamePromise = runtime.exportProjectZip("p1", "full");
    await vi.waitFor(() => expect(sentExports()).toHaveLength(1));
    const req1 = sentExports()[0]!;
    port.emit({
      ch: "bin",
      id: req1.id,
      ok: true,
      zip: { filename: "   ", body: new ArrayBuffer(64) },
    });
    await expect(emptyNamePromise).rejects.toThrow("worker export response contained invalid ZIP archive");

    const tinyBodyPromise = runtime.exportProjectZip("p1", "full");
    await vi.waitFor(() => expect(sentExports()).toHaveLength(2));
    const req2 = sentExports()[1]!;
    port.emit({
      ch: "bin",
      id: req2.id,
      ok: true,
      zip: { filename: "backup.zip", body: new ArrayBuffer(10) },
    });
    await expect(tinyBodyPromise).rejects.toThrow("worker export response contained invalid ZIP archive");
  });
});
