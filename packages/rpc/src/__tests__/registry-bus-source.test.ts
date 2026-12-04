import { afterEach, describe, expect, it, vi } from "vitest";
import { GLOBAL_BUS_PROJECT_ID, RpcErrorCode } from "@spherse/contracts";
import { RpcAppError, type RpcBusEvent, type RpcBusSource } from "../context.js";
import {
  createRpcBusSource,
  createRpcRegistry,
  defineChannel,
  type BusEmit,
  type ChannelProvider,
  type RpcBusSourceOptions,
} from "../registry/index.js";
import { mountGroup, type MountedGroup } from "../testing.js";

function provider(payload: string): ChannelProvider {
  return {
    attach: (emit) => {
      emit({ type: "hello", payload });
      return () => {};
    },
  };
}

function catchError(run: () => void): RpcAppError {
  try {
    run();
  } catch (err) {
    expect(err).toBeInstanceOf(RpcAppError);
    return err as RpcAppError;
  }
  throw new Error("expected the bus attach to throw");
}

function createSource(overrides: Partial<RpcBusSourceOptions> = {}) {
  const appChannels = new Map<string, ChannelProvider>([["debug", provider("app")]]);
  const projectChannels = new Map<string, ChannelProvider>([["agent", provider("project")]]);
  const resolveProject = vi.fn((projectId: string) => (projectId === "p1" ? { channels: projectChannels } : undefined));
  const source: RpcBusSource = createRpcBusSource({ appChannels, resolveProject, ...overrides });
  const received: RpcBusEvent[] = [];
  const attach = (projectId: string, channel: string) => source.attach(projectId, channel, (event) => received.push(event));
  return { source, attach, received, resolveProject, projectChannels };
}

describe("createRpcBusSource", () => {
  it("routes __global__ to the app-level table without resolving a project", () => {
    const f = createSource();
    expect(GLOBAL_BUS_PROJECT_ID).toBe("__global__");

    const result = f.attach(GLOBAL_BUS_PROJECT_ID, "debug");

    expect(result).toEqual({ ok: true, detach: expect.any(Function) });
    expect(f.received).toEqual([{ type: "hello", payload: "app" }]);
    expect(f.resolveProject).not.toHaveBeenCalled();
  });

  it("routes a project id through resolveProject to the project's table and hands back its detach", () => {
    const detach = vi.fn();
    const f = createSource();
    f.projectChannels.set("agent", { attach: () => detach });

    const result = f.attach("p1", "agent");

    expect(f.resolveProject).toHaveBeenCalledTimes(1);
    expect(f.resolveProject).toHaveBeenCalledWith("p1");
    expect(result).toEqual({ ok: true, detach });
    expect(f.received).toEqual([]);
  });

  it("throws 100 for an unknown project", () => {
    const f = createSource();

    const err = catchError(() => f.attach("nobody", "agent"));

    expect(err.code).toBe(RpcErrorCode.AppNotFound);
    expect(err.message).toBe("Unknown project: nobody");
  });

  it("lets the 100 thrown by resolveProject pass through unchanged", () => {
    const f = createSource({
      resolveProject: () => {
        throw new RpcAppError(100, "Unknown project");
      },
    });

    expect(catchError(() => f.attach("p1", "agent")).message).toBe("Unknown project");
    expect(f.attach(GLOBAL_BUS_PROJECT_ID, "debug").ok).toBe(true);
  });

  it("throws -32000 for a channel that the addressed table does not provide", () => {
    const f = createSource();

    for (const [projectId, channel] of [
      ["p1", "debug"],
      ["p1", "fs-watch"],
      [GLOBAL_BUS_PROJECT_ID, "agent"],
      [GLOBAL_BUS_PROJECT_ID, "nope"],
    ] as const) {
      const err = catchError(() => f.attach(projectId, channel));
      expect(err.code, `${projectId}:${channel}`).toBe(RpcErrorCode.ScopeNotSupported);
      expect(err.message, `${projectId}:${channel}`).toBe(`Unsupported bus channel: ${channel}`);
    }
  });

  it("propagates a failing provider attach with its error code", () => {
    const failure = new RpcAppError(100, "watcher unavailable");
    const f = createSource({
      appChannels: new Map([
        [
          "fs-watch",
          {
            attach: () => {
              throw failure;
            },
          },
        ],
      ]),
    });

    expect(catchError(() => f.attach(GLOBAL_BUS_PROJECT_ID, "fs-watch"))).toBe(failure);
  });
});

describe("createRpcBusSource detach", () => {
  const listeners = new Set<BusEmit>();
  const channel = defineChannel({
    name: "probe-channel",
    channel: "probe",
    attach: (_ctx, _config, emit) => {
      listeners.add(emit);
      return () => {
        listeners.delete(emit);
      };
    },
  });
  const mounted: MountedGroup[] = [];

  afterEach(async () => {
    for (const result of mounted.splice(0)) await result.dispose();
  });

  it("stops forwarding after detach and stays callable once the provider is destroyed", async () => {
    const rpc = createRpcRegistry();
    mounted.push(await mountGroup(channel, { config: { rpc } }));
    const source = createRpcBusSource({ appChannels: rpc.channels, resolveProject: () => undefined });
    const received: RpcBusEvent[] = [];
    const attached = source.attach(GLOBAL_BUS_PROJECT_ID, "probe", (event) => received.push(event));
    if (!attached.ok) throw new Error("bus attach failed");
    const { detach } = attached;

    expect(listeners.size).toBe(1);
    for (const emit of listeners) emit({ type: "first", payload: 1 });
    expect(received).toEqual([{ type: "first", payload: 1 }]);

    detach();
    detach();
    for (const emit of listeners) emit({ type: "second", payload: 2 });
    expect(received).toHaveLength(1);
    expect(listeners.size).toBe(0);

    await mounted[0].dispose();

    expect(rpc.channels.size).toBe(0);
    expect(() => detach()).not.toThrow();
  });
});
