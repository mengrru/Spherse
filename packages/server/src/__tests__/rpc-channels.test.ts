import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Writable } from "node:stream";
import { GLOBAL_BUS_PROJECT_ID } from "@spherse/contracts";
import type { FsWatchEvent } from "@spherse/core";
import { createAgentHost, type AgentHost } from "@spherse/core";
import { RpcAppError } from "@spherse/rpc/host";
import { attachAppRpc, createRpcBusSource, type RpcBusEvent, type RpcRegistry } from "@spherse/rpc/registry";
import { mountGroup } from "@spherse/rpc/testing";
import { acquireFsWatch, releaseFsWatch, type FsWatchListener } from "../bus/fs-watcher.js";
import { addDebugSubscriber, createDebugBusStream, removeDebugSubscriber, type DebugSubscriber } from "../lib/debug-sink.js";
import { debugChannel } from "../rpc/debug-channel.js";
import { fsWatchChannel } from "../rpc/fs-watch-channel.js";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

vi.mock("../lib/debug-sink.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/debug-sink.js")>();
  return { ...actual, addDebugSubscriber: vi.fn(actual.addDebugSubscriber) };
});

function lastDebugSubscriber(): DebugSubscriber {
  const calls = vi.mocked(addDebugSubscriber).mock.calls;
  const subscriber = calls.at(-1)?.[0];
  if (!subscriber) throw new Error("no debug subscriber was registered");
  return subscriber;
}

function writeAsync(stream: Writable, chunk: Buffer | string): Promise<void> {
  return new Promise((resolve) => {
    stream.write(chunk, () => resolve());
  });
}

interface Subscription {
  events: RpcBusEvent[];
  detach(): void;
}

describe("fs-watch channel", () => {
  let tmpDir: string;
  let project: TestProject;
  let watchers: Array<(event: FsWatchEvent) => void>;
  let closers: Array<ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rpc-fs-watch-channel-"));
    project = await openTestProject(tmpDir, { projectName: "FsWatch" });
    watchers = [];
    closers = [];
    vi.spyOn(project.handle.project.fsPort, "watch").mockImplementation((_rel, onChange) => {
      watchers.push(onChange);
      const close = vi.fn();
      closers.push(close);
      return close;
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await closeTestProject(project);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function subscribe(): Subscription {
    const events: RpcBusEvent[] = [];
    const provider = project.rpc.channels.get("fs-watch");
    if (!provider) throw new Error("fs-watch channel is not registered on the project");
    const detach = provider.attach((event) => events.push(event));
    return { events, detach };
  }

  it("is a required project-level channel that injects the project service", () => {
    expect(fsWatchChannel).toMatchObject({
      name: "rpc-fs-watch",
      inject: ["project"],
      optional: false,
      channelNames: ["fs-watch"],
    });
  });

  it("acquires one watcher on the project fs port and forwards change events", () => {
    const { events } = subscribe();

    expect(project.handle.project.fsPort.watch).toHaveBeenCalledTimes(1);
    expect(project.handle.project.fsPort.watch).toHaveBeenCalledWith("", expect.any(Function));

    watchers[0]({ relPath: "AGENTS.md", kind: "change" });
    expect(events).toEqual([{ type: "change", payload: { eventType: "change", path: "AGENTS.md" } }]);

    watchers[0]({ relPath: "notes/new.md", kind: "add" });
    expect(events.at(-1)).toEqual({ type: "change", payload: { eventType: "rename", path: "notes/new.md" } });
  });

  it("shares one watcher between subscribers and closes it only after the last detach", () => {
    const first = subscribe();
    const second = subscribe();
    expect(watchers).toHaveLength(1);

    watchers[0]({ relPath: "AGENTS.md", kind: "change" });
    expect(first.events).toHaveLength(1);
    expect(second.events).toHaveLength(1);

    first.detach();
    first.detach();
    expect(closers[0]).not.toHaveBeenCalled();

    watchers[0]({ relPath: "AGENTS.md", kind: "change" });
    expect(first.events).toHaveLength(1);
    expect(second.events).toHaveLength(2);

    second.detach();
    expect(closers[0]).toHaveBeenCalledTimes(1);
  });

  it("throws 100 when the fs port cannot be watched and does not register the listener", () => {
    vi.mocked(project.handle.project.fsPort.watch!).mockImplementationOnce(() => {
      throw new Error("watch boom");
    });

    expect(() => subscribe()).toThrow(expect.objectContaining({ code: 100, message: "watch boom" }));

    const { events } = subscribe();
    expect(watchers).toHaveLength(1);
    watchers[0]({ relPath: "AGENTS.md", kind: "change" });
    expect(events).toHaveLength(1);
  });

  it("reports an unknown project as 100 and a missing channel as -32000 through the shared bus source", () => {
    const source = createRpcBusSource({
      appChannels: new Map(),
      resolveProject: (projectId) => (projectId === project.projectId ? project.rpc : undefined),
    });

    expect(() => source.attach("nobody", "fs-watch", () => {})).toThrow(
      expect.objectContaining({ code: 100, message: "Unknown project: nobody" }),
    );
    expect(() => source.attach(project.projectId, "debug", () => {})).toThrow(
      expect.objectContaining({ code: -32000, message: "Unsupported bus channel: debug" }),
    );
    expect(source.attach(project.projectId, "fs-watch", () => {}).ok).toBe(true);
  });

  it("releases the project watcher when the project closes and leaves a stale detach harmless", async () => {
    const { detach } = subscribe();
    expect(closers[0]).not.toHaveBeenCalled();

    await project.handle.fiber.dispose();

    expect(closers[0]).toHaveBeenCalledTimes(1);
    expect(() => detach()).not.toThrow();

    const late = vi.fn();
    expect(acquireFsWatch(project.handle.project.fsPort, project.projectId, late)).toEqual({ ok: true });
    expect(watchers).toHaveLength(2);
    releaseFsWatch(project.projectId, late);
    expect(closers[1]).toHaveBeenCalledTimes(1);
  });
});

type AcquireFsWatch = (
  fsPort: unknown,
  projectId: string,
  listener: FsWatchListener,
) => { ok: true } | { ok: false; error: Error };

function fakePool(acquireFsWatch = vi.fn<AcquireFsWatch>(() => ({ ok: true }))) {
  const releaseFsWatch = vi.fn();
  return { acquireFsWatch, releaseFsWatch, fsWatch: { acquireFsWatch, releaseFsWatch } };
}

async function mountWired(pool: ReturnType<typeof fakePool>) {
  const mounted = await mountGroup(fsWatchChannel, {
    services: { project: { projectId: "p-wired", fsPort: { name: "wired" } } },
    config: { fsWatch: pool.fsWatch },
  });
  onTestFinished(() => mounted.dispose());
  const provider = mounted.channels.get("fs-watch");
  if (!provider) throw new Error("fs-watch channel is not registered by mountGroup");
  return { mounted, provider };
}

describe("fs-watch channel wiring", () => {
  it("exposes the channel through mountGroup and resolves its watcher from the project config", async () => {
    const pool = fakePool();
    const { mounted, provider } = await mountWired(pool);
    const events: RpcBusEvent[] = [];

    const detach = provider.attach((event) => events.push(event));
    const listener = pool.acquireFsWatch.mock.calls[0][2];

    expect([...mounted.channels.keys()]).toEqual(["fs-watch"]);
    expect(pool.acquireFsWatch).toHaveBeenCalledWith({ name: "wired" }, "p-wired", expect.any(Function));
    listener("p-wired", { eventType: "change", path: "AGENTS.md" });
    expect(events).toEqual([{ type: "change", payload: { eventType: "change", path: "AGENTS.md" } }]);

    detach();
    detach();

    expect(pool.releaseFsWatch).toHaveBeenCalledTimes(1);
    expect(pool.releaseFsWatch).toHaveBeenCalledWith("p-wired", listener);
  });

  it("maps a failed acquisition to 100 without registering a release", async () => {
    const pool = fakePool(vi.fn<AcquireFsWatch>(() => ({ ok: false, error: new Error("watch boom") })));
    const { provider } = await mountWired(pool);

    expect(() => provider.attach(() => {})).toThrow(expect.objectContaining({ code: 100, message: "watch boom" }));

    expect(pool.releaseFsWatch).not.toHaveBeenCalled();
  });

  it("releases an attached watcher when the channel is disposed without a detach", async () => {
    const pool = fakePool();
    const { mounted, provider } = await mountWired(pool);
    provider.attach(() => {});

    await mounted.dispose();

    expect(pool.releaseFsWatch).toHaveBeenCalledTimes(1);
    expect(pool.releaseFsWatch).toHaveBeenCalledWith("p-wired", pool.acquireFsWatch.mock.calls[0][2]);
  });
});

describe("debug channel", () => {
  let host: AgentHost;
  let appRpc: RpcRegistry;

  beforeEach(async () => {
    host = await createAgentHost();
    appRpc = await attachAppRpc(host.ctx, { groups: [], channels: [debugChannel] });
  });

  afterEach(async () => {
    await host.dispose();
  });

  function subscribe(): Subscription {
    const events: RpcBusEvent[] = [];
    const provider = appRpc.channels.get("debug");
    if (!provider) throw new Error("debug channel is not registered on the host");
    const detach = provider.attach((event) => events.push(event));
    return { events, detach };
  }

  it("is a required host-level channel named debug", () => {
    expect(debugChannel).toMatchObject({ name: "rpc-debug-channel", optional: false, channelNames: ["debug"] });
    expect(debugChannel.inject).toBeUndefined();
    expect([...appRpc.channels.keys()]).toEqual(["debug"]);
  });

  it("receives debug envelopes via createDebugBusStream", async () => {
    const { events, detach } = subscribe();
    await writeAsync(createDebugBusStream(), Buffer.from("hello world"));

    expect(events).toEqual([{ type: "log", payload: { line: "hello world" } }]);
    detach();
  });

  it("stops receiving after detach", async () => {
    const { events, detach } = subscribe();
    await writeAsync(createDebugBusStream(), Buffer.from("first"));
    expect(events).toHaveLength(1);

    detach();
    detach();

    await writeAsync(createDebugBusStream(), Buffer.from("second"));
    expect(events).toHaveLength(1);
  });

  it("skips empty lines and envelopes without a type", async () => {
    const { events } = subscribe();
    await writeAsync(createDebugBusStream(), Buffer.from("   "));
    expect(events).toHaveLength(0);

    const subscriber = lastDebugSubscriber();
    for (const envelope of ["not json", JSON.stringify({ payload: 1 })]) {
      subscriber(envelope);
    }
    subscriber(JSON.stringify({ type: "trace", payload: null }));
    subscriber(JSON.stringify({ type: "metric", payload: { n: 1 } }));

    expect(events).toEqual([
      { type: "trace", payload: {} },
      { type: "metric", payload: { n: 1 } },
    ]);
  });

  it("subscribes through the shared bus source under GLOBAL_BUS_PROJECT_ID only", async () => {
    const source = createRpcBusSource({ appChannels: appRpc.channels, resolveProject: () => undefined });
    const received: RpcBusEvent[] = [];

    const attached = source.attach(GLOBAL_BUS_PROJECT_ID, "debug", (event) => received.push(event));
    if (!attached.ok) throw new Error("debug attach failed");
    await writeAsync(createDebugBusStream(), Buffer.from("global only"));
    expect(received).toEqual([{ type: "log", payload: { line: "global only" } }]);

    for (const projectId of ["p1", "nobody"]) {
      expect(() => source.attach(projectId, "debug", () => {})).toThrow(RpcAppError);
    }
    expect(received).toHaveLength(1);
    attached.detach();
  });

  it("addDebugSubscriber/removeDebugSubscriber manage the set", async () => {
    const fn = vi.fn();
    addDebugSubscriber(fn);
    addDebugSubscriber(fn);

    const stream = createDebugBusStream();
    await writeAsync(stream, Buffer.from("ping"));
    expect(fn).toHaveBeenCalledTimes(1);

    removeDebugSubscriber(fn);
    await writeAsync(stream, Buffer.from("pong"));
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
