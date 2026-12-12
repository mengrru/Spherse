import { afterEach, describe, expect, it, vi } from "vitest";
import { RpcWorkerTransport, RuntimeWorker } from "../client/runtime-transport.js";

const READY_SIGNAL = "spherse-worker-ready";
const ERROR_SIGNAL = "spherse-worker-error";
const SHUTDOWN_SIGNAL = "spherse-worker-shutdown";
const SHUTDOWN_ACK_SIGNAL = "spherse-worker-shutdown-ack";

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

  it("keeps the DedicatedWorker when entering bfcache (persisted pagehide)", async () => {
    const { port } = await connectTransport();

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));

    expect(port.terminate).not.toHaveBeenCalled();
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
      await vi.advanceTimersByTimeAsync(30_000);
      await rejection;
      expect(port.terminate).toHaveBeenCalledTimes(1);

      const second = transport.connect();
      port.emit({ type: READY_SIGNAL });
      await expect(second).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
