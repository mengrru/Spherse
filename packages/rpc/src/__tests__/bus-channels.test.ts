import { afterEach, describe, expect, it, vi } from "vitest";
import type { Component, FsWatchEvent, TriggerEventPayload, TriggerService } from "@spherse/core";
import { busAgentSessionChannels, busFsWatchChannel, busTriggerChannel } from "../bus/index.js";
import { RpcAppError } from "../host/index.js";
import {
  attachProjectRpc,
  createRpcBusSource,
  type RpcBusEvent,
  type RpcRegistry,
} from "../registry/index.js";
import { createRpcRegistry } from "../registry/registry.js";
import {
  TEST_AGENT_PROFILE,
  closeRealProject,
  inertHub,
  openRealProject,
  scriptedReply,
  type RealProject,
} from "./registry-test-support.js";

type TriggerEntryInput = Parameters<TriggerService["create"]>[1];
type TriggerWireEvent = { type: string; payload: TriggerEventPayload & Record<string, unknown> };

interface Subscription {
  events: RpcBusEvent[];
  detach(): void;
}

const ALL_CHANNELS = [busAgentSessionChannels, busTriggerChannel, busFsWatchChannel] as const;

const types = (subscription: Subscription): string[] => subscription.events.map((event) => event.type);
const keys = (subscription: Subscription): string[][] =>
  subscription.events.map((event) => Object.keys(event.payload as object));

function projectPool() {
  const projects: RealProject[] = [];
  return {
    async open(options: Parameters<typeof openRealProject>[0] = {}): Promise<RealProject> {
      const project = await openRealProject(options);
      projects.push(project);
      return project;
    },
    async closeAll(): Promise<void> {
      for (const project of projects.splice(0)) await closeRealProject(project);
    },
  };
}

function busOf(project: RealProject, rpc: RpcRegistry) {
  const projectId = project.handle.project.projectId;
  const source = createRpcBusSource({
    appChannels: new Map(),
    resolveProject: (id) => (id === projectId ? rpc : undefined),
  });
  const subscribe = (channel: string): Subscription => {
    const events: RpcBusEvent[] = [];
    const { detach } = source.attach(projectId, channel, (event) => events.push(event));
    return { events, detach };
  };
  return { projectId, source, subscribe };
}

async function wire(project: RealProject) {
  const rpc = await attachProjectRpc(project.handle, { chatHub: inertHub, groups: [], channels: ALL_CHANNELS });
  return { project, rpc, ...busOf(project, rpc) };
}

function triggersOf(project: RealProject): TriggerService {
  const triggers = project.handle.ctx.get("triggers") as TriggerService | undefined;
  if (!triggers) throw new Error("trigger capability is not registered in this project");
  return triggers;
}

function eventTrigger(eventName: string, mode: TriggerEntryInput["mode"] = "new_session"): TriggerEntryInput {
  const now = 1_700_000_000_000;
  return {
    id: `trigger-${eventName}`,
    name: eventName,
    enabled: true,
    type: "event",
    eventName,
    mode,
    message: "say hi",
    notify: false,
    createdAt: now,
    updatedAt: now,
  };
}

describe("bus agent / session channels on a real core project", () => {
  const pool = projectPool();

  afterEach(() => pool.closeAll());

  it("forwards agent and session changes with the wire payloads", async () => {
    const { project, subscribe } = await wire(await pool.open());
    const agentBus = subscribe("agent");
    const sessionBus = subscribe("session");
    const { handle } = project;

    const agent = await handle.agents.create("alpha", TEST_AGENT_PROFILE);
    expect(agentBus.events).toEqual([{ type: "agent_updated", payload: { agentId: agent.id, action: "created" } }]);
    expect(sessionBus.events).toEqual([]);

    const sessionId = await handle.sessions.createSession(agent.id);
    expect(sessionBus.events).toEqual([
      { type: "session_updated", payload: { agentId: agent.id, sessionId, action: "created" } },
    ]);

    await handle.sessions.renameSession(agent.id, sessionId, "Renamed");
    expect(sessionBus.events.at(-1)).toEqual({
      type: "session_updated",
      payload: { agentId: agent.id, sessionId, action: "updated" },
    });

    await handle.sessions.delete(agent.id, sessionId);
    expect(sessionBus.events.at(-1)).toEqual({
      type: "session_updated",
      payload: { agentId: agent.id, sessionId, action: "deleted" },
    });

    await handle.agents.update(agent.id, TEST_AGENT_PROFILE.replace("Registry Agent", "Renamed Agent"));
    await handle.deleteAgent(agent.id);

    expect(agentBus.events).toEqual([
      { type: "agent_updated", payload: { agentId: agent.id, action: "created" } },
      { type: "agent_updated", payload: { agentId: agent.id, action: "updated" } },
      { type: "agent_updated", payload: { agentId: agent.id, action: "deleted" } },
    ]);
    expect(keys(agentBus)).toEqual([["agentId", "action"], ["agentId", "action"], ["agentId", "action"]]);
    expect(keys(sessionBus)).toEqual([
      ["agentId", "sessionId", "action"],
      ["agentId", "sessionId", "action"],
      ["agentId", "sessionId", "action"],
    ]);
  });

  it("keeps each channel scoped to its own project", async () => {
    const first = await wire(await pool.open());
    const second = await wire(await pool.open());
    const firstBus = first.subscribe("agent");
    const secondBus = second.subscribe("agent");

    const secondAgent = await second.project.handle.agents.create("beta", TEST_AGENT_PROFILE);
    const firstAgent = await first.project.handle.agents.create("alpha", TEST_AGENT_PROFILE);
    await second.project.handle.deleteAgent(secondAgent.id);

    expect(firstAgent.id).not.toBe(secondAgent.id);
    expect(firstBus.events).toEqual([{ type: "agent_updated", payload: { agentId: firstAgent.id, action: "created" } }]);
    expect(secondBus.events).toEqual([
      { type: "agent_updated", payload: { agentId: secondAgent.id, action: "created" } },
      { type: "agent_updated", payload: { agentId: secondAgent.id, action: "deleted" } },
    ]);
  });

  it("releases every channel with the project and leaves stale detaches harmless", async () => {
    const { project, rpc, subscribe } = await wire(await pool.open());
    const agentBus = subscribe("agent");
    const sessionBus = subscribe("session");
    expect([...rpc.channels.keys()]).toEqual(["agent", "session", "trigger", "fs-watch"]);

    await project.handle.fiber.dispose();

    expect(rpc.channels.size).toBe(0);
    expect(() => {
      agentBus.detach();
      sessionBus.detach();
    }).not.toThrow();
  });

  it("releases the listeners on detach instead of leaving them on the component fiber", async () => {
    const project = await pool.open();
    const rpc = createRpcRegistry();
    const agentFiber = project.handle.ctx.use(busAgentSessionChannels, { rpc });
    const triggerFiber = project.handle.ctx.use(busTriggerChannel, { rpc });
    await Promise.all([agentFiber, triggerFiber]);
    const baseline = [agentFiber.getEffects().length, triggerFiber.getEffects().length];
    const { subscribe } = busOf(project, rpc);

    const agent = subscribe("agent");
    const session = subscribe("session");
    const first = subscribe("trigger");
    const second = subscribe("trigger");
    expect([agentFiber.getEffects().length, triggerFiber.getEffects().length]).toEqual([
      baseline[0] + 4,
      baseline[1] + 8,
    ]);

    agent.detach();
    agent.detach();
    first.detach();
    expect([agentFiber.getEffects().length, triggerFiber.getEffects().length]).toEqual([
      baseline[0] + 1,
      baseline[1] + 4,
    ]);

    session.detach();
    second.detach();
    expect([agentFiber.getEffects().length, triggerFiber.getEffects().length]).toEqual(baseline);
  });
});

describe("bus trigger channel on a real core project", () => {
  const pool = projectPool();

  afterEach(async () => {
    vi.restoreAllMocks();
    await pool.closeAll();
  });

  it("forwards the four trigger events with the payloads both hosts emit today", async () => {
    const project = await pool.open({ scripted: true });
    const { subscribe } = await wire(project);
    const triggerBus = subscribe("trigger");
    const triggers = triggersOf(project);
    const agent = await project.handle.agents.create("triggered", TEST_AGENT_PROFILE);
    const entry = eventTrigger("user:ping");

    await triggers.create(agent.id, entry);
    expect(triggerBus.events).toEqual([
      {
        type: "trigger_updated",
        payload: { agentId: agent.id, triggerId: entry.id, trigger: expect.objectContaining(entry) },
      },
    ]);

    scriptedReply(project, "pong");
    expect(await triggers.onUserEvent("user:ping", "")).toBe(1);
    await vi.waitFor(() => expect(types(triggerBus)).toContain("trigger_completed"));

    const [, triggered, completed] = triggerBus.events as TriggerWireEvent[];
    expect(triggered).toEqual({
      type: "trigger_triggered",
      payload: {
        agentId: agent.id,
        triggerId: entry.id,
        eventName: "user:ping",
        sessionId: undefined,
        triggeredAt: expect.any(Number),
      },
    });
    expect(Object.keys(triggered.payload)).toEqual(["agentId", "triggerId", "eventName", "sessionId", "triggeredAt"]);
    expect(completed).toEqual({
      type: "trigger_completed",
      payload: { agentId: agent.id, triggerId: entry.id, sessionId: expect.any(String), status: "success" },
    });

    const broken: TriggerEntryInput = { ...eventTrigger("user:boom"), id: "trigger-broken", mode: "existing_session" };
    await triggers.create(agent.id, broken);
    expect(await triggers.onUserEvent("user:boom", "")).toBe(1);
    await vi.waitFor(() => expect(types(triggerBus)).toContain("trigger_failed"));
    expect(triggerBus.events.at(-1)).toEqual({
      type: "trigger_failed",
      payload: { agentId: agent.id, triggerId: broken.id, error: expect.any(String) },
    });

    await triggers.delete(agent.id, entry.id);
    const removed = triggerBus.events.at(-1) as TriggerWireEvent;
    expect(removed.type).toBe("trigger_updated");
    expect(removed.payload).toMatchObject({ agentId: agent.id, triggerId: entry.id });
    expect(Object.keys(removed.payload)).toEqual(["agentId", "triggerId", "trigger"]);
    expect(removed.payload.trigger).toBeUndefined();

    expect(types(triggerBus)).toEqual([
      "trigger_updated",
      "trigger_triggered",
      "trigger_completed",
      "trigger_updated",
      "trigger_triggered",
      "trigger_failed",
      "trigger_updated",
    ]);
  });

  it("stops delivering after detach while other subscribers keep receiving", async () => {
    const { project, rpc, subscribe } = await wire(await pool.open());
    const first = subscribe("trigger");
    const second = subscribe("trigger");
    const triggers = triggersOf(project);
    const agent = await project.handle.agents.create("triggered", TEST_AGENT_PROFILE);
    await triggers.create(agent.id, eventTrigger("user:one"));
    expect([first.events.length, second.events.length]).toEqual([1, 1]);

    first.detach();
    first.detach();

    await triggers.create(agent.id, { ...eventTrigger("user:two"), id: "trigger-two" });
    expect(first.events).toHaveLength(1);
    expect(second.events).toHaveLength(2);
    expect((second.events[1].payload as { triggerId: string }).triggerId).toBe("trigger-two");

    await project.handle.fiber.dispose();

    expect(rpc.channels.size).toBe(0);
    expect(() => second.detach()).not.toThrow();
  });

  it("stays out of the registry while the trigger capability is absent and appears when it arrives", async () => {
    const removed: Component[] = [];
    const project = await pool.open({
      plugins: (builtin) => {
        for (const component of builtin) {
          if (component.name === "trigger") removed.push(component);
        }
        return builtin.filter((component) => component.name !== "trigger");
      },
    });
    expect(removed).toHaveLength(1);
    const { rpc, subscribe } = await wire(project);
    expect(busTriggerChannel.optional).toBe(true);

    expect([...rpc.channels.keys()]).toEqual(["agent", "session", "fs-watch"]);
    expect(() => subscribe("trigger")).toThrow(
      expect.objectContaining({ code: -32000, message: "Unsupported bus channel: trigger" }),
    );

    const plugin = project.handle.ctx.use(removed[0]);
    await plugin;
    const triggerBus = subscribe("trigger");
    const agent = await project.handle.agents.create("triggered", TEST_AGENT_PROFILE);
    await triggersOf(project).create(agent.id, eventTrigger("user:late"));
    expect(types(triggerBus)).toEqual(["trigger_updated"]);

    await plugin.dispose();

    expect(rpc.channels.has("trigger")).toBe(false);
    expect(() => triggerBus.detach()).not.toThrow();
    expect(rpc.channels.has("trigger")).toBe(false);
  });

  it("reports an unknown project as 100 through the shared bus source", async () => {
    const { source } = await wire(await pool.open());

    let caught: unknown;
    try {
      source.attach("nobody", "trigger", () => {});
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(RpcAppError);
    expect(caught).toMatchObject({ code: 100, message: "Unknown project: nobody" });
  });
});

describe("bus fs-watch channel on a real core project", () => {
  const pool = projectPool();

  afterEach(async () => {
    vi.restoreAllMocks();
    await pool.closeAll();
  });

  function spyFsWatch(project: RealProject) {
    const handlers: Array<(event: FsWatchEvent) => void> = [];
    const closers: Array<ReturnType<typeof vi.fn>> = [];
    const watchSpy = vi.spyOn(project.handle.project.fsPort, "watch").mockImplementation((_rel, onChange) => {
      handlers.push(onChange);
      const closer = vi.fn();
      closers.push(closer);
      return closer;
    });
    return { handlers, closers, watchSpy };
  }

  it("is a required project-level channel named bus-fs-watch-channel", () => {
    expect(busFsWatchChannel).toMatchObject({
      name: "bus-fs-watch-channel",
      inject: ["project"],
      optional: false,
      channelNames: ["fs-watch"],
    });
  });

  it("filters watched categories, noise segments and .spdata.tmp, normalizes slashes and maps vocabulary", async () => {
    const project = await pool.open();
    const { handlers, closers, watchSpy } = spyFsWatch(project);
    const { subscribe } = await wire(project);

    const sub = subscribe("fs-watch");
    expect(watchSpy).toHaveBeenCalledTimes(1);

    handlers[0]({ relPath: "AGENTS.md", kind: "change" });
    handlers[0]({ relPath: "CHANGELOG.md", kind: "change" });
    handlers[0]({ relPath: "notes\\new.md", kind: "add" });
    handlers[0]({ relPath: ".spherse/theme.css", kind: "change" });
    handlers[0]({ relPath: ".spherse/project.yaml", kind: "change" });
    handlers[0]({ relPath: ".spherse/agents/bot/theme.css", kind: "change" });
    handlers[0]({ relPath: ".spherse/skills/demo/SKILL.md", kind: "unlink" });
    handlers[0]({ relPath: "node_modules/pkg/index.js", kind: "change" });
    handlers[0]({ relPath: ".git/HEAD", kind: "change" });
    handlers[0]({ relPath: "data/.app.data.json.spdata.tmp", kind: "add" });
    handlers[0]({ relPath: ".app.data.json.spdata.tmp", kind: "unlink" });
    handlers[0]({ relPath: "notes/draft.md.spsync.tmp", kind: "add" });
    handlers[0]({ relPath: ".spherse/agents/bot/profile.md", kind: "change" });
    handlers[0]({ relPath: ".spherse/agents/bot/sessions.db-wal", kind: "change" });
    handlers[0]({ relPath: ".spherse/agents/bot/sessions/s1/meta.json", kind: "change" });
    handlers[0]({ relPath: ".spherse/agents/bot/sessions/s1/00000000.jsonl", kind: "change" });
    handlers[0]({ relPath: ".spherse/agents/bot/sessions/s1/.meta.json.spmeta.tmp", kind: "add" });
    handlers[0]({ relPath: ".spherse/agents/bot/memory/entries.jsonl", kind: "change" });

    expect(sub.events).toEqual([
      { type: "change", payload: { eventType: "change", path: "AGENTS.md" } },
      { type: "change", payload: { eventType: "change", path: "CHANGELOG.md" } },
      { type: "change", payload: { eventType: "rename", path: "notes/new.md" } },
      { type: "change", payload: { eventType: "change", path: ".spherse/theme.css" } },
      { type: "change", payload: { eventType: "change", path: ".spherse/project.yaml" } },
      { type: "change", payload: { eventType: "change", path: ".spherse/agents/bot/theme.css" } },
      { type: "change", payload: { eventType: "rename", path: ".spherse/skills/demo/SKILL.md" } },
    ]);

    sub.detach();
    expect(closers[0]).toHaveBeenCalledTimes(1);
  });

  it("shares one watcher across subscribers, isolates projects, and releases effects on detach or dispose", async () => {
    const first = await pool.open();
    const second = await pool.open();
    const spyA = spyFsWatch(first);
    const spyB = spyFsWatch(second);
    const rpcA = createRpcRegistry();
    const fiberA = first.handle.ctx.use(busFsWatchChannel, { rpc: rpcA });
    await fiberA;
    const baseline = fiberA.getEffects().length;
    const busA = busOf(first, rpcA);
    const busB = await wire(second);

    const subA1 = busA.subscribe("fs-watch");
    const subA2 = busA.subscribe("fs-watch");
    const subB = busB.subscribe("fs-watch");
    expect(spyA.watchSpy).toHaveBeenCalledTimes(1);
    expect(spyB.watchSpy).toHaveBeenCalledTimes(1);
    expect(fiberA.getEffects().length).toBe(baseline + 2);

    spyA.handlers[0]({ relPath: "a.md", kind: "change" });
    spyB.handlers[0]({ relPath: "b.md", kind: "add" });
    expect(subA1.events).toEqual([{ type: "change", payload: { eventType: "change", path: "a.md" } }]);
    expect(subA2.events).toEqual([{ type: "change", payload: { eventType: "change", path: "a.md" } }]);
    expect(subB.events).toEqual([{ type: "change", payload: { eventType: "rename", path: "b.md" } }]);

    subA1.detach();
    subA1.detach();
    expect(spyA.closers[0]).not.toHaveBeenCalled();
    expect(fiberA.getEffects().length).toBe(baseline + 1);

    subA2.detach();
    expect(spyA.closers[0]).toHaveBeenCalledTimes(1);
    expect(fiberA.getEffects().length).toBe(baseline);

    await second.handle.fiber.dispose();
    expect(spyB.closers[0]).toHaveBeenCalledTimes(1);
    expect(() => subB.detach()).not.toThrow();
  });

  it("maps watch acquisition failures to RpcAppError 100 without leaking listeners", async () => {
    const project = await pool.open();
    const { handlers, watchSpy } = spyFsWatch(project);
    watchSpy.mockImplementationOnce(() => {
      throw new Error("watch boom");
    });
    const { subscribe } = await wire(project);

    expect(() => subscribe("fs-watch")).toThrow(expect.objectContaining({ code: 100, message: "watch boom" }));

    const recovered = subscribe("fs-watch");
    expect(handlers).toHaveLength(1);
    handlers[0]({ relPath: "AGENTS.md", kind: "change" });
    expect(recovered.events).toEqual([{ type: "change", payload: { eventType: "change", path: "AGENTS.md" } }]);
    recovered.detach();
  });
});
