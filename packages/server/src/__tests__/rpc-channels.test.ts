import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Writable } from "node:stream";
import { GLOBAL_BUS_PROJECT_ID } from "@spherse/contracts";
import type { FsWatchEvent } from "@spherse/core";
import { createAgentHost, type AgentHost } from "@spherse/core";
import { busFsWatchChannel } from "@spherse/rpc/bus";
import { RpcAppError } from "@spherse/rpc/host";
import { attachAppRpc, createRpcBusSource, type RpcBusEvent, type RpcRegistry } from "@spherse/rpc/registry";
import { addDebugSubscriber, createDebugBusStream, removeDebugSubscriber, type DebugSubscriber } from "../lib/debug-sink.js";
import { debugChannel } from "../rpc/debug-channel.js";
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

describe("fs-watch channel on server project", () => {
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

  it("mounts the shared busFsWatchChannel and forwards filtered fs events", () => {
    expect(busFsWatchChannel).toMatchObject({
      name: "bus-fs-watch-channel",
      inject: ["project"],
      optional: false,
      channelNames: ["fs-watch"],
    });

    const { events, detach } = subscribe();
    expect(watchers).toHaveLength(1);

    watchers[0]({ relPath: "AGENTS.md", kind: "change" });
    watchers[0]({ relPath: "notes/new.md", kind: "add" });
    watchers[0]({ relPath: ".notes.data.json.spdata.tmp", kind: "add" });
    expect(events).toEqual([
      { type: "change", payload: { eventType: "change", path: "AGENTS.md" } },
      { type: "change", payload: { eventType: "rename", path: "notes/new.md" } },
    ]);

    detach();
    expect(closers[0]).toHaveBeenCalledTimes(1);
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
    const attached = source.attach(project.projectId, "fs-watch", () => {});
    expect(attached).toEqual({ detach: expect.any(Function) });
    attached.detach();
  });

  it("releases the project watcher when the project closes and leaves a stale detach harmless", async () => {
    const { detach } = subscribe();
    expect(closers[0]).not.toHaveBeenCalled();

    await project.handle.fiber.dispose();

    expect(closers[0]).toHaveBeenCalledTimes(1);
    expect(() => detach()).not.toThrow();
  });
});

describe("fs-watch channel contract over real NodeFsPort", () => {
  let tmpDir: string;
  let project: TestProject;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rpc-fs-watch-real-"));
    project = await openTestProject(tmpDir, { projectName: "RealFsWatch" });
  });

  afterEach(async () => {
    await closeTestProject(project);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("delivers real NodeFsPort file updates through ProjectService and filters noise", async () => {
    const events: RpcBusEvent[] = [];
    const provider = project.rpc.channels.get("fs-watch");
    if (!provider) throw new Error("fs-watch channel is not registered on the project");
    const detach = provider.attach((event) => events.push(event));
    try {
      await new Promise((resolve) => setTimeout(resolve, 200));
      events.length = 0;

      await project.handle.project.writeFile("docs/real.md", "v1");
      await project.handle.project.writeFile("docs/.data.json.spdata.tmp", "tmp");

      await vi.waitFor(() => {
        expect(events).toContainEqual({
          type: "change",
          payload: { eventType: "rename", path: "docs/real.md" },
        });
      });
      expect(
        events.some((event) => String((event.payload as { path?: string }).path).endsWith(".spdata.tmp")),
      ).toBe(false);
    } finally {
      detach();
    }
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

    const { detach } = source.attach(GLOBAL_BUS_PROJECT_ID, "debug", (event) => received.push(event));
    await writeAsync(createDebugBusStream(), Buffer.from("global only"));
    expect(received).toEqual([{ type: "log", payload: { line: "global only" } }]);

    for (const projectId of ["p1", "nobody"]) {
      expect(() => source.attach(projectId, "debug", () => {})).toThrow(RpcAppError);
    }
    expect(received).toHaveLength(1);
    detach();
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
