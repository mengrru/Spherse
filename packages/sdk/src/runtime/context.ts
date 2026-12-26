import { call } from "./messaging.js";

export interface SpherseRuntime {
  sessionId: string;
  agentId?: string;
  projectId?: string;
}

declare global {
  interface Window {
    __SPHERSE__?: SpherseRuntime;
  }
}

type RuntimeWaiter = (value: SpherseRuntime | null) => void;

let runtime: SpherseRuntime | null = null;
let resolved = false;
let inflight: Promise<SpherseRuntime | null> | null = null;
let waiters: RuntimeWaiter[] = [];

type RuntimeMessage = { type: "spherse:runtime" } & Partial<SpherseRuntime>;

function flushWaiters(value: SpherseRuntime | null): void {
  const pending = waiters;
  waiters = [];
  for (const resolve of pending) resolve(value);
}

function applyRuntime(message: RuntimeMessage): void {
  if (!message.sessionId) return;
  runtime = {
    sessionId: message.sessionId,
    agentId: message.agentId,
    projectId: message.projectId,
  };
  resolved = true;
  try {
    window.__SPHERSE__ = runtime;
  } catch {
    void 0;
  }
  flushWaiters(runtime);
}

export function seedFromInjectedGlobal(): void {
  try {
    const injected = window.__SPHERSE__;
    if (injected && injected.sessionId) {
      runtime = injected;
      resolved = true;
    }
  } catch {
    void 0;
  }
}

export function installRuntimeListener(): void {
  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    const data = event.data as RuntimeMessage | null;
    if (data && data.type === "spherse:runtime") applyRuntime(data);
  });
}

export function getRuntime(): Promise<SpherseRuntime | null> {
  if (resolved) return Promise.resolve(runtime);
  if (!inflight) {
    inflight = new Promise<SpherseRuntime | null>((resolve) => {
      let settled = false;
      const finish = (value: SpherseRuntime | null) => {
        if (settled) return;
        settled = true;
        inflight = null;
        resolve(value);
      };
      waiters.push(finish);
      call<SpherseRuntime | null>("runtime.get", {}).then(
        (result) => {
          if (settled) return;
          if (result && typeof result === "object" && typeof result.sessionId === "string" && result.sessionId) {
            applyRuntime({ type: "spherse:runtime", ...result });
            return;
          }
          runtime = null;
          resolved = true;
          flushWaiters(null);
        },
        () => {
          if (settled) return;
          const idx = waiters.indexOf(finish);
          if (idx >= 0) waiters.splice(idx, 1);
          finish(null);
        },
      );
    });
  }
  return inflight;
}

export function peekRuntime(): SpherseRuntime | null {
  return runtime;
}
