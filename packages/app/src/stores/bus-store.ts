import { create } from "zustand";
import { GLOBAL_BUS_PROJECT_ID, parseBusScope, busScope, type BusChannelScope } from "@spherse/contracts";
import type { HostBridge } from "../lib/host-bridge";
import type { RpcClient } from "@spherse/rpc";
import { disposeSharedRpcClient, getSharedRpcClient } from "../lib/rpc/shared";
import { useAppStore } from "./app-store";

export type BusChannel = "trigger" | "agent" | "session" | "fs-watch" | "debug";
export type BusStatus = "idle" | "connecting" | "open" | "closed" | "failed" | "fatal";
export type BusHandler = (type: string, payload: unknown) => void;

interface BusStore {
  status: BusStatus;
  /** Timestamp of the last successful (re)connection; null before the first connection. */
  resumedAt: number | null;
  init: (bridge: HostBridge) => Promise<void>;
  resumeProbe: () => void;
  addHandler: (projectId: string, channel: BusChannel, handler: BusHandler) => void;
  removeHandler: (projectId: string, channel: BusChannel, handler: BusHandler) => void;
  emitAgentTriggerEvent: (projectId: string, eventName: string, payload?: string) => void;
  teardown: () => void;
}

interface RpcBusDispatcher {
  dispatch: (event: { event: string; payload: unknown }) => void;
  removeEvent: () => void;
}

interface RpcBusBinding {
  baseUrl: string;
  client: RpcClient;
  dispatchers: Map<string, RpcBusDispatcher>;
  removeClosed: (() => void) | undefined;
  removeReopen: (() => void) | undefined;
  connectPromise: Promise<void> | null;
}

let rpcBinding: RpcBusBinding | null = null;
let initGeneration = 0;
let bindChain: Promise<void> = Promise.resolve();
const handlers = new Map<string, Set<BusHandler>>();

function keyFor(projectId: string, channel: BusChannel): string {
  return `${projectId}::${channel}`;
}

function scopeFor(projectId: string, channel: BusChannel): string {
  return channel === "debug"
    ? busScope(GLOBAL_BUS_PROJECT_ID, "debug")
    : busScope(projectId, channel as BusChannelScope);
}

function dispatchRpcEvent(scope: string, type: string, payload: unknown): void {
  const bus = parseBusScope(scope);
  if (!bus) return;
  const subs = handlers.get(keyFor(bus.projectId, bus.channel as BusChannel));
  if (subs) {
    for (const h of subs) h(type, payload);
  }
}

function subscribeScope(projectId: string, channel: BusChannel): void {
  const binding = rpcBinding;
  if (!binding) return;
  const scope = scopeFor(projectId, channel);
  const dispatch = (event: { event: string; payload: unknown }) =>
    dispatchRpcEvent(scope, event.event, event.payload);
  const removeEvent = binding.client.onEvent(scope, dispatch);
  binding.dispatchers.set(scope, { dispatch, removeEvent });
  void binding.client.subscribe(scope).catch(() => {});
}

interface BindResult {
  binding: RpcBusBinding;
  action: "connect" | "reconnect" | "wait";
}

async function bindRpcBus(
  set: (partial: Partial<BusStore>) => void,
  get: () => BusStore,
  bridge: HostBridge,
  gen: number,
): Promise<BindResult | null> {
  const baseUrl = await bridge.getServerBaseUrl();
  if (gen !== initGeneration) return null;
  if (!baseUrl) {
    if (rpcBinding) {
      const oldBaseUrl = rpcBinding.baseUrl;
      teardownRpcBus();
      disposeSharedRpcClient(oldBaseUrl);
    }
    set({ status: "idle" });
    return null;
  }

  const getAccessToken = async () => {
    const live = useAppStore.getState().connection;
    if (live.baseUrl === baseUrl && live.accessToken !== null) return live.accessToken;
    return (await bridge.getServerAccessToken?.()) ?? null;
  };

  const client = getSharedRpcClient(baseUrl, getAccessToken, { authority: "bridge" });

  if (rpcBinding && rpcBinding.baseUrl === baseUrl && rpcBinding.client === client) {
    const status = get().status;
    if (status === "open") return null;
    if (status === "connecting") {
      return rpcBinding.connectPromise ? { binding: rpcBinding, action: "wait" } : null;
    }
    set({ status: "connecting" });
    return { binding: rpcBinding, action: "reconnect" };
  }

  if (rpcBinding) {
    const oldBaseUrl = rpcBinding.baseUrl;
    teardownRpcBus();
    if (oldBaseUrl !== baseUrl) {
      disposeSharedRpcClient(oldBaseUrl);
    }
  }

  const binding: RpcBusBinding = {
    baseUrl,
    client,
    dispatchers: new Map(),
    removeClosed: undefined,
    removeReopen: undefined,
    connectPromise: null,
  };
  rpcBinding = binding;
  binding.removeClosed = client.onClosed((info) => {
    if (rpcBinding !== binding) return;
    set({ status: info?.reason ?? "closed" });
  });
  binding.removeReopen = client.onReopen(() => {
    if (rpcBinding !== binding) return;
    set({ status: "open", resumedAt: Date.now() });
    for (const scope of binding.dispatchers.keys()) {
      void client.subscribe(scope).catch(() => {});
    }
  });
  replaySubscriptions();
  set({ status: "connecting" });
  return { binding, action: "connect" };
}

async function finishBindConnect(
  set: (partial: Partial<BusStore>) => void,
  get: () => BusStore,
  result: BindResult,
  gen: number,
): Promise<void> {
  const { binding, action } = result;
  if (action === "wait") {
    await binding.connectPromise;
    return;
  }
  const run = (async () => {
    try {
      if (action === "reconnect") {
        await binding.client.reconnect();
      } else {
        await binding.client.connect();
      }
      if (gen !== initGeneration || rpcBinding !== binding) return;
      if (get().status !== "open") {
        set({ status: "open", resumedAt: Date.now() });
      }
    } catch {
      if (gen !== initGeneration || rpcBinding !== binding) return;
      if (get().status === "connecting") {
        set({ status: binding.client.getCloseInfo()?.reason ?? "closed" });
      }
    }
  })().finally(() => {
    if (binding.connectPromise === run) {
      binding.connectPromise = null;
    }
  });
  binding.connectPromise = run;
  await run;
}

function replaySubscriptions(): void {
  const binding = rpcBinding;
  if (!binding) return;
  for (const key of handlers.keys()) {
    const sep = key.indexOf("::");
    const projectId = key.slice(0, sep);
    const channel = key.slice(sep + 2) as BusChannel;
    if (binding.dispatchers.has(scopeFor(projectId, channel))) continue;
    subscribeScope(projectId, channel);
  }
}

function teardownRpcBus(): void {
  const binding = rpcBinding;
  if (!binding) return;
  for (const dispatcher of binding.dispatchers.values()) {
    dispatcher.removeEvent();
  }
  for (const scope of binding.dispatchers.keys()) {
    binding.client.unsubscribe(scope);
  }
  binding.dispatchers.clear();
  binding.removeClosed?.();
  binding.removeReopen?.();
  rpcBinding = null;
}

export const useBusStore = create<BusStore>((set, get) => ({
  status: "idle",
  resumedAt: null,

  init(bridge) {
    const gen = initGeneration;
    const bindTask = bindChain.then(
      () => bindRpcBus(set, get, bridge, gen),
      () => bindRpcBus(set, get, bridge, gen),
    );
    bindChain = bindTask.then(
      () => undefined,
      () => undefined,
    );
    return bindTask.then((result) => {
      if (!result || gen !== initGeneration) return;
      return finishBindConnect(set, get, result, gen);
    });
  },

  resumeProbe() {
    rpcBinding?.client.probe();
  },

  addHandler(projectId, channel, handler) {
    const key = keyFor(projectId, channel);
    let subs = handlers.get(key);
    const wasEmpty = !subs || subs.size === 0;
    if (!subs) {
      subs = new Set();
      handlers.set(key, subs);
    }
    subs.add(handler);
    if (wasEmpty) subscribeScope(projectId, channel);
  },

  removeHandler(projectId, channel, handler) {
    const key = keyFor(projectId, channel);
    const subs = handlers.get(key);
    if (!subs) return;
    subs.delete(handler);
    if (subs.size === 0) {
      handlers.delete(key);
      const binding = rpcBinding;
      if (!binding) return;
      const scope = scopeFor(projectId, channel);
      const dispatcher = binding.dispatchers.get(scope);
      if (!dispatcher) return;
      binding.client.unsubscribe(scope);
      dispatcher.removeEvent();
      binding.dispatchers.delete(scope);
    }
  },

  emitAgentTriggerEvent(projectId, eventName, payload) {
    void rpcBinding?.client
      .call("bus.emitTriggerEvent", { projectId, eventName, ...(payload !== undefined ? { payload } : {}) })
      .catch((err: unknown) => {
        console.warn("[bus-store] emit trigger event failed:", err);
      });
  },

  teardown() {
    initGeneration += 1;
    bindChain = Promise.resolve();
    teardownRpcBus();
    handlers.clear();
    set({ status: "idle", resumedAt: null });
  },
}));
