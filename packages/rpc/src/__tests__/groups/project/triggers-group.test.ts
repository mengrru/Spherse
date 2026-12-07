import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { triggersGroup } from "../../../methods/triggers-group.js";
import { scriptedReply } from "../../registry-test-support.js";
import {
  agentDir,
  createAgent,
  dataOf,
  expectMethodMissing,
  projectPool,
  triggersOf,
  withoutPlugins,
  type GroupedProject,
  type TriggerEntry,
  type TriggerLogEntry,
} from "./support.js";

const TRIGGER_METHODS = [
  "triggers.list",
  "triggers.listProject",
  "triggers.get",
  "triggers.create",
  "triggers.update",
  "triggers.delete",
  "triggers.run",
  "triggers.resetBinding",
  "triggers.logs",
  "bus.emitTriggerEvent",
];

const TIME_TRIGGER = { type: "time", cron: "0 9 * * *", mode: "new_session", message: "good morning", notify: false };
const EVENT_TRIGGER = {
  type: "event",
  eventName: "user:ping",
  mode: "new_session",
  message: "pong {{payload}}",
  notify: false,
};
const REUSABLE_TRIGGER = { type: "event", eventName: "user:reuse", mode: "reusable_session", message: "again", notify: false };

const notFound = { ok: false, error: { code: 100, message: "Trigger not found" } };

async function createTrigger(project: GroupedProject, agentId: string, input: Record<string, unknown>): Promise<TriggerEntry> {
  return dataOf<TriggerEntry>(await project.call("triggers.create", { agentId, ...input }));
}

async function latestLog(project: GroupedProject, agentId: string): Promise<TriggerLogEntry> {
  let logs: TriggerLogEntry[] = [];
  await vi.waitFor(async () => {
    logs = dataOf<TriggerLogEntry[]>(await project.call("triggers.logs", { agentId }));
    expect(logs.at(-1)).toMatchObject({ status: "success" });
  });
  return logs.at(-1)!;
}

describe("rpc-triggers on a real core project", () => {
  const pool = projectPool();

  afterEach(async () => {
    vi.restoreAllMocks();
    await pool.closeAll();
  });

  it("registers the nine trigger methods plus bus.emitTriggerEvent as an optional group", async () => {
    const project = await pool.open({ groups: [triggersGroup] });

    expect(triggersGroup).toMatchObject({ name: "rpc-triggers", inject: ["triggers"], optional: true });
    expect([...project.rpc.methods.keys()]).toEqual(TRIGGER_METHODS);
  });

  it("triggers.create rejects invalid input before touching the service and persists valid entries", async () => {
    const project = await pool.open({ groups: [triggersGroup] });
    const agent = await createAgent(project);
    const ref = { agentId: agent.id };
    const rejected: Array<[Record<string, unknown>, string]> = [
      [{ ...TIME_TRIGGER, cron: "not a cron" }, "invalid cron expression"],
      [{ type: "event", mode: "new_session", message: "m", notify: false }, "eventName is required for event type"],
      [{ ...EVENT_TRIGGER, eventName: "   " }, "eventName is required for event type"],
      [{ ...EVENT_TRIGGER, eventName: "sp:internal" }, "eventName cannot use reserved prefix 'sp:'"],
      [{ ...EVENT_TRIGGER, mode: "existing_session" }, "targetSessionId is required for existing_session mode"],
      [{ ...EVENT_TRIGGER, unexpected: true }, "Invalid params for triggers.create"],
    ];
    for (const [input, message] of rejected) {
      expect(await project.call("triggers.create", { ...ref, ...input })).toMatchObject({
        ok: false,
        error: { code: -32602, message },
      });
    }
    expect(await triggersOf(project).list(agent.id)).toEqual([]);

    const morning = await createTrigger(project, agent.id, { ...TIME_TRIGGER, name: "morning" });
    expect(morning).toEqual({
      id: expect.any(String),
      name: "morning",
      enabled: true,
      type: "time",
      cron: "0 9 * * *",
      mode: "new_session",
      message: "good morning",
      notify: false,
      createdAt: expect.any(Number),
      updatedAt: expect.any(Number),
    });
    const ping = await createTrigger(project, agent.id, EVENT_TRIGGER);
    const index = path.join(agentDir(project, agent), "triggers", "index.yml");
    expect(fs.readFileSync(index, "utf-8")).toContain("name: morning");
    expect(fs.readFileSync(index, "utf-8")).toContain("eventName: user:ping");

    expect(dataOf(await project.call("triggers.get", { ...ref, triggerId: morning.id }))).toEqual(morning);
    expect(dataOf(await project.call("triggers.list", ref))).toEqual([
      { ...morning, nextTriggerAt: expect.any(Number) },
      { ...ping, nextTriggerAt: null },
    ]);
    expect(dataOf(await project.call("triggers.listProject"))).toEqual({
      ok: true,
      triggers: [
        { agentId: agent.id, ...morning, nextTriggerAt: expect.any(Number) },
        { agentId: agent.id, ...ping, nextTriggerAt: null },
      ],
    });
    expect(dataOf(await project.call("triggers.logs", ref))).toEqual([]);
  });

  it("triggers.update merges the patch with the stored entry and never forwards routing params", async () => {
    const project = await pool.open({ groups: [triggersGroup] });
    const agent = await createAgent(project);
    const ref = { agentId: agent.id };
    const morning = await createTrigger(project, agent.id, TIME_TRIGGER);
    const ping = await createTrigger(project, agent.id, EVENT_TRIGGER);
    const triggerRef = { ...ref, triggerId: morning.id };

    expect(dataOf(await project.call("triggers.update", { ...triggerRef, enabled: false, message: "updated message" }))).toEqual(
      expect.objectContaining({
        id: morning.id,
        enabled: false,
        message: "updated message",
        type: "time",
        cron: "0 9 * * *",
      }),
    );
    const stored = await triggersOf(project).get(agent.id, morning.id);
    expect(stored).toMatchObject({ enabled: false, message: "updated message" });
    expect(Object.keys(stored!)).not.toContain("projectId");

    for (const [input, message] of [
      [{ cron: "nope" }, "invalid cron expression"],
      [{ mode: "existing_session" }, "targetSessionId is required for existing_session mode"],
    ] as const) {
      expect(await project.call("triggers.update", { ...triggerRef, ...input })).toMatchObject({
        ok: false,
        error: { code: -32602, message },
      });
    }
    expect(await triggersOf(project).get(agent.id, morning.id)).toEqual(stored);

    expect(await project.call("triggers.update", { ...ref, triggerId: ping.id, eventName: "sp:reserved" })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "eventName cannot use reserved prefix 'sp:'" },
    });

    expect(await project.call("triggers.update", { ...ref, triggerId: "nobody", enabled: true })).toMatchObject(notFound);
    expect(await project.call("triggers.get", { ...ref, triggerId: "nobody" })).toMatchObject(notFound);
  });

  it("triggers.resetBinding only applies to reusable triggers; triggers.delete removes the entry", async () => {
    const project = await pool.open({ groups: [triggersGroup] });
    const agent = await createAgent(project);
    const ref = { agentId: agent.id };
    const morning = await createTrigger(project, agent.id, TIME_TRIGGER);
    const reusable = await createTrigger(project, agent.id, REUSABLE_TRIGGER);

    expect(await project.call("triggers.resetBinding", { ...ref, triggerId: morning.id })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "reset-binding only applies to reusable_session triggers" },
    });
    expect(dataOf(await project.call("triggers.resetBinding", { ...ref, triggerId: reusable.id }))).toMatchObject({
      id: reusable.id,
      mode: "reusable_session",
    });
    expect((await triggersOf(project).get(agent.id, reusable.id))?.boundSessionId).toBeUndefined();
    expect(await project.call("triggers.resetBinding", { ...ref, triggerId: "nobody" })).toMatchObject(notFound);

    expect(dataOf(await project.call("triggers.delete", { ...ref, triggerId: morning.id }))).toEqual({ ok: true });
    expect((await triggersOf(project).list(agent.id)).map((entry) => entry.id)).toEqual([reusable.id]);
    expect(dataOf(await project.call("triggers.delete", { ...ref, triggerId: "nobody" }))).toEqual({ ok: true });
    expect(dataOf(await project.call("triggers.list", ref))).toEqual([
      expect.objectContaining({ id: reusable.id, nextTriggerAt: null }),
    ]);
  });

  it("triggers.run fires the trigger on the real service and the run lands in a triggered session", async () => {
    const project = await pool.open({ groups: [triggersGroup], scripted: true });
    const agent = await createAgent(project);
    const morning = await createTrigger(project, agent.id, TIME_TRIGGER);
    scriptedReply(project, "morning done");

    expect(dataOf(await project.call("triggers.run", { agentId: agent.id, triggerId: morning.id }))).toEqual({ ok: true });

    const log = await latestLog(project, agent.id);
    expect(log).toMatchObject({ triggerId: morning.id, triggerName: "0 9 * * *", sessionId: expect.any(String) });
    expect(await project.handle.sessions.getSession(agent.id, log.sessionId)).toMatchObject({
      source: "triggered",
      status: "active",
    });
    const events = await project.handle.agents.get(agent.id)!.sessions.readEvents(log.sessionId);
    expect(events[0]).toMatchObject({
      type: "user/message",
      data: {
        message: { role: "user", content: [{ type: "text", text: "good morning" }] },
        source: "triggered",
        triggerName: "0 9 * * *",
      },
    });
    expect(await project.call("triggers.run", { agentId: agent.id, triggerId: "nobody" })).toMatchObject(notFound);
  });

  it("bus.emitTriggerEvent fires matching event triggers with the payload and ignores reserved or unknown names", async () => {
    const project = await pool.open({ groups: [triggersGroup], scripted: true });
    const agent = await createAgent(project);
    const ping = await createTrigger(project, agent.id, EVENT_TRIGGER);
    const triggered: string[] = [];
    triggersOf(project).on("trigger_triggered", (payload) => triggered.push(payload.triggerId));
    scriptedReply(project, "pong");

    expect(dataOf(await project.call("bus.emitTriggerEvent", { eventName: "user:ping", payload: "ping" }))).toEqual({
      ok: true,
    });
    const log = await latestLog(project, agent.id);
    expect(log).toMatchObject({ triggerId: ping.id, triggerName: "user:ping" });
    const events = await project.handle.agents.get(agent.id)!.sessions.readEvents(log.sessionId);
    expect(events[0]).toMatchObject({
      type: "user/message",
      data: {
        message: { role: "user", content: [{ type: "text", text: "pong ping" }] },
        source: "triggered",
        triggerName: "user:ping",
      },
    });

    for (const eventName of ["sp:internal", "user:nobody-matches"]) {
      expect(dataOf(await project.call("bus.emitTriggerEvent", { eventName }))).toEqual({ ok: true });
    }
    expect(triggered).toEqual([ping.id]);
    expect(await project.handle.sessions.listSessions(agent.id)).toHaveLength(1);
    expect(await project.call("bus.emitTriggerEvent", { eventName: "" })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for bus.emitTriggerEvent" },
    });
  });

  it("stays unregistered while the trigger plugin is absent and follows it when it is mounted and unmounted", async () => {
    const removal = withoutPlugins("trigger");
    const project = await pool.open({ groups: [triggersGroup], plugins: removal.plugins });
    const agent = await createAgent(project);
    const ref = { agentId: agent.id };
    expect(removal.removed.map((component) => component.name)).toEqual(["trigger"]);

    expect(project.rpc.methods.size).toBe(0);
    expectMethodMissing(await project.call("triggers.list", ref), "triggers.list");
    expectMethodMissing(await project.call("bus.emitTriggerEvent", { eventName: "user:ping" }), "bus.emitTriggerEvent");
    expect(triggersGroup.methodSchemas.size).toBe(TRIGGER_METHODS.length);
    expect(await project.call("triggers.list", {})).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for triggers.list" },
    });

    const plugin = project.handle.ctx.use(removal.removed[0]);
    await plugin;

    expect([...project.rpc.methods.keys()]).toEqual(TRIGGER_METHODS);
    const ping = await createTrigger(project, agent.id, EVENT_TRIGGER);
    expect(dataOf(await project.call("triggers.list", ref))).toEqual([{ ...ping, nextTriggerAt: null }]);

    await plugin.dispose();

    expect(project.rpc.methods.size).toBe(0);
    expectMethodMissing(await project.call("triggers.list", ref), "triggers.list");
    expectMethodMissing(
      await project.call("bus.emitTriggerEvent", { eventName: "user:ping" }),
      "bus.emitTriggerEvent",
    );
  });
});
