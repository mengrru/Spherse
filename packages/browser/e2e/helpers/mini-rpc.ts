import type { Page } from "@playwright/test";

interface CapturedWorkerState {
  worker: Worker | null;
  ready: boolean;
  readyWaiters: Array<() => void>;
}

interface RpcWindow {
  __spherseCapturedWorker?: CapturedWorkerState;
  __spherseMiniRpc?: {
    call(method: string, params?: Record<string, unknown>): Promise<unknown>;
  };
}

export async function installMiniRpcHook(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as RpcWindow;
    const state: CapturedWorkerState = {
      worker: null,
      ready: false,
      readyWaiters: [],
    };
    w.__spherseCapturedWorker = state;
    const NativeWorker = window.Worker;
    if (typeof NativeWorker !== "function") return;
    const WrappedWorker = function (
      this: Worker,
      scriptURL: string | URL,
      options?: WorkerOptions,
    ): Worker {
      const instance = new NativeWorker(scriptURL, options);
      if (options?.name === "spherse-runtime") {
        state.worker = instance;
        state.ready = false;
        instance.addEventListener("message", (ev: MessageEvent) => {
          const data = ev.data as { ch?: unknown; kind?: unknown } | undefined;
          if (data?.ch === "ctrl" && data.kind === "ready") {
            state.ready = true;
            for (const wake of state.readyWaiters.splice(0)) wake();
          }
        });
      }
      return instance;
    } as unknown as typeof Worker;
    WrappedWorker.prototype = NativeWorker.prototype;
    Object.defineProperty(window, "Worker", {
      value: WrappedWorker,
      configurable: true,
      writable: true,
    });
  });
}

export async function setupMiniRpc(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const w = window as unknown as RpcWindow;
    const state = w.__spherseCapturedWorker;
    if (!state) {
      throw new Error("installMiniRpcHook(page) must be called before page.goto()");
    }
    const deadline = Date.now() + 30_000;
    while (!state.worker) {
      if (Date.now() > deadline) throw new Error("runtime DedicatedWorker not created within timeout");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (!state.ready) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("worker boot timeout")), Math.max(100, deadline - Date.now()));
        state.readyWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    const worker = state.worker;
    let nextId = 1_000_000;
    const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
    worker.addEventListener("message", (ev: MessageEvent) => {
      const envelope = ev.data as { ch?: unknown; frame?: unknown } | undefined;
      if (envelope?.ch !== "rpc") return;
      const parsed = typeof envelope.frame === "string" ? JSON.parse(envelope.frame) : envelope.frame;
      if (!parsed || typeof parsed !== "object" || parsed.type !== "result") return;
      const entry = pending.get(parsed.id);
      if (!entry) return;
      pending.delete(parsed.id);
      if (parsed.ok) entry.resolve(parsed.data);
      else entry.reject(new Error(`${parsed.method ?? "rpc"}: ${parsed.error?.message ?? "failed"}`));
    });
    w.__spherseMiniRpc = {
      call: (method: string, params: Record<string, unknown> = {}) =>
        new Promise((resolve, reject) => {
          const id = nextId++;
          pending.set(id, { resolve, reject });
          worker.postMessage({ ch: "rpc", frame: { type: "call", id, method, params } });
        }),
    };
  });
}

export async function rpcCall<T = unknown>(page: Page, method: string, params?: Record<string, unknown>): Promise<T> {
  return page.evaluate(
    ({ method, params }) => {
      const w = window as unknown as RpcWindow;
      if (!w.__spherseMiniRpc) throw new Error("mini rpc not initialized");
      return w.__spherseMiniRpc.call(method, params) as Promise<T>;
    },
    { method, params: params ?? {} },
  );
}
