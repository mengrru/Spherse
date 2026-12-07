import { afterEach, describe, expect, it, vi } from "vitest";
import type { TriggerEntry } from "../../../types.js";
import { triggerPlugin } from "../../../plugins/trigger/index.js";
import { TriggerManager } from "../../../plugins/trigger/trigger-manager.js";
import { TriggerService } from "../../../plugins/trigger/trigger-service.js";
import { assistantMessage, toolCallMessage } from "../../host/sessions-helpers.js";
import { openHarness, texts, type Harness } from "../../host/plugins-helpers.js";
import { makeEventEntry, openTriggerHarness, type TriggerHarness } from "./trigger-harness.js";

const TOOLS_PROFILE = `---
name: First Agent
tools:
  - emit_trigger_event
  - manage_trigger
---

First agent for testing.`;

let harness: Harness | undefined;

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await harness?.close();
  harness = undefined;
});

const toolResultOf = async (h: Harness, sessionId: string, toolName: string) =>
  (await h.sessions().getSessionHistory(h.agentId, sessionId)).find(
    (message) =>
      (message as { role?: string }).role === "toolResult" &&
      (message as { toolName?: string }).toolName === toolName,
  ) as unknown as { isError?: boolean; content: unknown; details: unknown };

const recentLogs = (h: TriggerHarness, agentId: string) => h.triggers.getRecentLogs(agentId, 10);

const triggeredSessions = async (h: TriggerHarness, agentId: string) =>
  (await h.sessions().listSessions(agentId)).filter((session) => session.source === "triggered");

describe("triggerPlugin lifecycle", () => {
  it("starts the scheduler timer when the service initializes and stops it on dispose", async () => {
    harness = await openHarness();
    const h = harness;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const before = vi.getTimerCount();

    const fiber = h.opened.handle.ctx.use(triggerPlugin);
    await fiber;

    expect(fiber.ctx.get("triggers")).toBeDefined();
    expect(vi.getTimerCount()).toBe(before + 1);

    await fiber.dispose();

    expect(vi.getTimerCount()).toBe(before);
  });

  it("ticks on the 10-minute wall-clock boundary and not after dispose", async () => {
    harness = await openHarness();
    const h = harness;
    const tick = vi.spyOn(TriggerManager.prototype, "onTimeTick");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date(Date.UTC(2026, 0, 1, 0, 0, 0)));

    const fiber = h.opened.handle.ctx.use(triggerPlugin);
    await fiber;

    await vi.advanceTimersByTimeAsync(10 * 60 * 1000 - 1);
    expect(tick).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(tick).toHaveBeenCalledTimes(2);

    await fiber.dispose();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(tick).toHaveBeenCalledTimes(2);
  });

  it("agent/deleted deletes the agent's triggers through the service", async () => {
    harness = await openHarness();
    const h = harness;
    const fiber = h.opened.handle.ctx.use(triggerPlugin);
    await fiber;
    const triggers = fiber.ctx.get("triggers");
    if (!triggers) throw new Error("triggers service missing");
    const deleteAll = vi.spyOn(TriggerService.prototype, "deleteAllForAgent");

    await h.opened.handle.deleteAgent(h.agentId);

    expect(deleteAll).toHaveBeenCalledTimes(1);
    expect(deleteAll.mock.calls[0][0]).toBe(h.agentId);
    expect(await triggers.list(h.agentId)).toEqual([]);
  });
});

describe("trigger tools", () => {
  it("registers emit_trigger_event and manage_trigger; list runs without approval while write actions ask for it", async () => {
    const h = await openTriggerHarness(TOOLS_PROFILE);
    harness = h;
    const sessionId = await h.sessions().createSession(h.agentId);
    const asked: string[] = [];
    const onEvent = (decision: unknown) => (event: { type: string; requestId?: string; toolName?: string }) => {
      if (event.type !== "control_request") return;
      asked.push(event.toolName ?? "");
      void h.sessions().resolveControlRequest(sessionId, event.requestId!, decision);
    };

    h.stubs.scripted([
      toolCallMessage([{ id: "tc-1", name: "manage_trigger", arguments: { action: "list" } }]),
      assistantMessage("done"),
    ]);
    await h.sessions().sendMessage(sessionId, "list them", [], onEvent({ approved: true }));

    expect(asked).toEqual([]);
    expect(texts((await toolResultOf(h, sessionId, "manage_trigger")).content)).toContain("has no triggers");

    h.stubs.scripted([
      toolCallMessage([
        {
          id: "tc-2",
          name: "manage_trigger",
          arguments: { action: "create", type: "event", event_name: "done", mode: "reusable_session", message: "review it" },
        },
      ]),
      assistantMessage("done"),
    ]);
    await h.sessions().sendMessage(sessionId, "create one", [], onEvent({ approved: true }));

    expect(asked).toEqual(["manage_trigger"]);
    const created = await h.triggers.list(h.agentId);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ type: "event", eventName: "done", mode: "reusable_session", message: "review it" });

    h.stubs.scripted([
      toolCallMessage([{ id: "tc-3", name: "manage_trigger", arguments: { action: "delete", trigger_id: created[0].id } }]),
      assistantMessage("done"),
    ]);
    await h.sessions().sendMessage(sessionId, "delete it", [], onEvent({ approved: false, reason: "nope" }));

    expect(asked).toEqual(["manage_trigger", "manage_trigger"]);
    const results = (await h.sessions().getSessionHistory(h.agentId, sessionId)).filter(
      (message) => (message as { role?: string }).role === "toolResult",
    ) as unknown as Array<{
      content: unknown;
      details: unknown;
    }>;
    const rejected = results.at(-1);
    expect(texts(rejected?.content)).toBe("Execution rejected by user: nope.");
    expect(rejected?.details).toMatchObject({ rejected: true, reason: "nope" });
    expect(await h.triggers.list(h.agentId)).toHaveLength(1);
  });

  it("emit_trigger_event fires the matching event trigger of another agent through the sessions service", async () => {
    const h = await openTriggerHarness(TOOLS_PROFILE);
    harness = h;
    const target: TriggerEntry = makeEventEntry({ eventName: "chapter-done", message: "Review {{payload}} please" });
    await h.triggers.create(h.otherAgentId, target);
    const sessionId = await h.sessions().createSession(h.agentId);
    h.stubs.scripted([
      toolCallMessage([{ id: "tc-1", name: "emit_trigger_event", arguments: { event_name: "chapter-done", payload: "ch1" } }]),
      assistantMessage("done"),
    ]);

    await h.sessions().sendMessage(sessionId, "hand off", [], () => {});

    expect(texts((await toolResultOf(h, sessionId, "emit_trigger_event")).content)).toContain("1 trigger(s) fired");
    await vi.waitFor(async () => {
      expect((await recentLogs(h, h.otherAgentId)).at(-1)).toMatchObject({ triggerId: target.id, status: "success" });
    });
    const triggered = await triggeredSessions(h, h.otherAgentId);
    expect(triggered).toHaveLength(1);
    const history = await h.sessions().getRecentSessionHistory(h.otherAgentId, triggered[0].id, 10);
    const first = history.entries[0] as unknown as { message: { role: string; content: unknown }; source?: string };
    expect(first).toMatchObject({ source: "triggered", triggerName: "chapter-done" });
    expect(first.message.role).toBe("user");
    expect(texts(first.message.content)).toBe("Review ch1 please");
    expect(await recentLogs(h, h.agentId)).toEqual([]);
  });
});

describe("event trigger end to end", () => {
  it("creates a triggered session, sends the templated message and logs success", async () => {
    const h = await openTriggerHarness();
    harness = h;
    h.stubs.scripted([assistantMessage("ok")]);
    const seen: string[] = [];
    h.triggers.on("trigger_triggered", (payload) => seen.push(`triggered:${payload.eventName}`));
    h.triggers.on("trigger_completed", (payload) => seen.push(`completed:${payload.sessionId}`));
    const entry = makeEventEntry({ eventName: "ping", message: "Hello {{payload}}" });
    await h.triggers.create(h.agentId, entry);

    expect(await h.triggers.onUserEvent("ping", "world")).toBe(1);

    await vi.waitFor(async () => {
      expect((await recentLogs(h, h.agentId)).at(-1)).toMatchObject({ triggerId: entry.id, status: "success" });
    });
    const sessions = await triggeredSessions(h, h.agentId);
    expect(sessions).toHaveLength(1);
    expect(seen).toEqual(["triggered:ping", `completed:${sessions[0].id}`]);
    const history = await h.sessions().getRecentSessionHistory(h.agentId, sessions[0].id, 10);
    const entries = history.entries as unknown as Array<{ message: { role: string; content: unknown }; source?: string }>;
    expect(entries.map((item) => item.message.role)).toEqual(["user", "assistant"]);
    expect(entries[0]).toMatchObject({ source: "triggered", triggerName: "ping" });
    expect(texts(entries[0].message.content)).toBe("Hello world");
    expect(h.sessions().hasActiveSession(sessions[0].id)).toBe(true);
    const logs = await recentLogs(h, h.agentId);
    expect(logs.map((log) => log.status)).toEqual(["running", "success"]);
    expect(logs[1]).toMatchObject({ sessionId: sessions[0].id, agentName: "First Agent" });
  });

  it("records a failed run and emits trigger_failed when the turn ends with an error", async () => {
    const h = await openTriggerHarness();
    harness = h;
    h.stubs.scripted([assistantMessage("boom", "error")]);
    const failed = vi.fn();
    h.triggers.on("trigger_failed", failed);
    const entry = makeEventEntry({ eventName: "ping" });
    await h.triggers.create(h.agentId, entry);

    await h.triggers.onUserEvent("ping", "");

    await vi.waitFor(async () => {
      expect((await recentLogs(h, h.agentId)).at(-1)).toMatchObject({ triggerId: entry.id, status: "failed" });
    });
    expect((await recentLogs(h, h.agentId)).at(-1)?.error).toContain("provider down");
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed.mock.calls[0][0]).toMatchObject({ agentId: h.agentId, triggerId: entry.id });
  });

  it("does not fire again while the previous run of the same trigger is still in progress", async () => {
    const h = await openTriggerHarness();
    harness = h;
    const gate = h.stubs.gated();
    const entry = makeEventEntry({ eventName: "ping" });
    await h.triggers.create(h.agentId, entry);

    expect(await h.triggers.onUserEvent("ping", "one")).toBe(1);
    await vi.waitFor(() => expect(gate.started()).toBe(1));
    const [running] = await triggeredSessions(h, h.agentId);
    expect(await h.triggers.onUserEvent("ping", "two")).toBe(0);
    expect(await triggeredSessions(h, h.agentId)).toHaveLength(1);

    h.sessions().abortSession(running.id);
    await vi.waitFor(async () => {
      expect((await recentLogs(h, h.agentId)).at(-1)).toMatchObject({ triggerId: entry.id, status: "failed" });
    });
    expect((await recentLogs(h, h.agentId)).at(-1)?.error).toBe("Error: turn aborted");
  });
});
