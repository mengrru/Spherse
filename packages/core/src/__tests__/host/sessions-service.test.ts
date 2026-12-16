import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConflictError, ModelNotConfiguredError, NotFoundError } from "../../errors.js";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { AgentProfile } from "../../types.js";
import { createAgentHost } from "../../host/create-agent-host.js";
import { openProject } from "../../host/open-project.js";
import { SessionsService } from "../../services/sessions/sessions-service.js";
import {
  closeProject,
  createRecordingLogger,
  createTempProject,
  makeStorage,
  openTempProject,
  type LogEntry,
  type OpenedProject,
} from "../helpers.js";
import {
  TEST_AGENT_PROFILE,
  agentStore,
  assistantEvent,
  assistantMessage,
  createTestAgent,
  rawService,
  scriptedStream,
  seedEvents,
  stubModels,
  unwrap,
  userEvent,
  type ModelStubs,
  type SeedEvent,
} from "./sessions-helpers.js";

const OTHER_PROFILE = TEST_AGENT_PROFILE.replace("Test Agent", "Other Agent");
const CONTEXT_WINDOW = 200_000;

describe("SessionsService — run config propagation", () => {
  let opened: OpenedProject;
  let stubs: ModelStubs;
  let agentId: string;

  const boot = async (runConfig?: { sampling?: { temperature: number } }): Promise<void> => {
    opened = await openTempProject({ existing: true, runConfig });
    stubs = stubModels(opened);
    agentId = (await createTestAgent(opened)).id;
  };

  beforeEach(async () => {
    await boot();
  });

  afterEach(async () => {
    stubs.restore();
    await closeProject(opened);
  });

  const send = (sessionId: string) => opened.handle.sessions.sendMessage(sessionId, "hi", [], () => {});

  it("passes the runConfig sampling to getChatStreamFn when a session opens", async () => {
    stubs.restore();
    await closeProject(opened);
    await boot({ sampling: { temperature: 0.3 } });

    await opened.handle.sessions.createSession(agentId);

    expect(stubs.stream).toHaveBeenCalledTimes(1);
    expect(stubs.stream).toHaveBeenLastCalledWith({ temperature: 0.3 });
  });

  it("updates sampling via setSampling for sessions opened afterwards", async () => {
    opened.handle.sessions.setSampling({ temperature: 0.5, topP: 0.8 });
    await opened.handle.sessions.createSession(agentId);

    expect(stubs.stream).toHaveBeenLastCalledWith({ temperature: 0.5, topP: 0.8 });
  });

  it("passes undefined after setSampling(undefined)", async () => {
    opened.handle.sessions.setSampling({ temperature: 0.5 });
    opened.handle.sessions.setSampling(undefined);
    await opened.handle.sessions.createSession(agentId);

    expect(stubs.stream).toHaveBeenLastCalledWith(undefined);
  });

  it("rebuilds the stream function of every live session on setSampling and the new one serves the next turn", async () => {
    const sessions = opened.handle.sessions;
    sessions.setDefaultModel("openai/gpt-4o");
    const first = await sessions.createSession(agentId);
    const second = await sessions.createSession(agentId);

    const before = stubs.scripted([assistantMessage("before swap")]);
    const swapped = scriptedStream([assistantMessage("swapped")]);
    stubs.stream.mockReturnValue(swapped.fn);
    stubs.stream.mockClear();
    sessions.setSampling({ temperature: 0.9 });

    expect(stubs.stream.mock.calls).toEqual([[{ temperature: 0.9 }], [{ temperature: 0.9 }]]);
    await send(first);
    await send(second);
    expect(swapped.calls()).toHaveLength(2);
    expect(before.calls()).toHaveLength(0);
    for (const sessionId of [first, second]) {
      expect(await sessions.getSessionHistory(agentId, sessionId)).toEqual([
        expect.objectContaining({ role: "user" }),
        expect.objectContaining({ role: "assistant", content: [{ type: "text", text: "swapped" }] }),
      ]);
    }
  });

  it("passes the setter's thinking level and the medium fallback to the wire", async () => {
    const sessions = opened.handle.sessions;
    sessions.setThinkingLevel("high");
    sessions.setDefaultModel("openai/gpt-4o");
    const stream = stubs.scripted([assistantMessage("ok")]);
    const sessionId = await sessions.createSession(agentId);

    await send(sessionId);
    expect(stream.calls().at(-1)?.reasoning).toBe("high");

    sessions.setThinkingLevel("low");
    await send(sessionId);
    expect(stream.calls().at(-1)?.reasoning).toBe("low");

    sessions.setThinkingLevel(undefined);
    await send(sessionId);
    expect(stream.calls().at(-1)?.reasoning).toBe("medium");
  });

  it("prefers the per-agent thinking level over the global setting", async () => {
    const pinned = await createTestAgent(opened, TEST_AGENT_PROFILE.replace("tools:\n  - read_file", "tools:\n  - read_file\nthinkingLevel: low"));
    const sessions = opened.handle.sessions;
    sessions.setThinkingLevel("off");
    sessions.setDefaultModel("openai/gpt-4o");
    const stream = stubs.scripted([assistantMessage("ok")]);
    const sessionId = await sessions.createSession(pinned.id);

    await send(sessionId);

    expect(stream.calls().at(-1)?.reasoning).toBe("low");
  });

  it("builds a session without resolving a model when none is configured", async () => {
    await opened.handle.sessions.createSession(agentId);

    expect(stubs.resolved()).toEqual([]);
  });

  it("treats an empty-string default model as unconfigured", async () => {
    opened.handle.sessions.setDefaultModel("");
    await opened.handle.sessions.createSession(agentId);

    expect(stubs.resolved()).toEqual([]);
  });

  it("throws ModelNotConfiguredError on sendMessage when no model is configured and succeeds afterwards", async () => {
    const sessions = opened.handle.sessions;
    const sessionId = await sessions.createSession(agentId);

    await expect(send(sessionId)).rejects.toBeInstanceOf(ModelNotConfiguredError);
    expect(await sessions.getSessionLastSeq(agentId, sessionId)).toBe(-1);

    sessions.setDefaultModel("openai/gpt-4o");
    const stream = stubs.scripted([assistantMessage("configured now")]);
    await expect(send(sessionId)).resolves.toBeUndefined();
    expect(stream.calls()).toHaveLength(1);
    expect(stream.calls()[0].model).toMatchObject({ id: "gpt-4o", provider: "openai" });
    expect(stream.calls()[0].messages.at(-1)).toMatchObject({ role: "user", content: [{ type: "text", text: "hi" }] });
  });

  it("hot-swaps the model of live sessions when setDefaultModel changes the global default", async () => {
    const sessions = opened.handle.sessions;
    sessions.setDefaultModel("p/first");
    const stream = stubs.scripted([assistantMessage("ok")]);
    const sessionId = await sessions.createSession(agentId);

    await send(sessionId);
    expect(stream.calls().at(-1)?.model).toMatchObject({ id: "first", provider: "p" });

    sessions.setDefaultModel("openai/gpt-4o");
    await send(sessionId);
    expect(stream.calls().at(-1)?.model).toMatchObject({ id: "gpt-4o", provider: "openai" });
  });

  it("does not override sessions whose profile pins a specific model", async () => {
    const pinned = await createTestAgent(opened, TEST_AGENT_PROFILE.replace("tools:\n  - read_file", "tools:\n  - read_file\nmodel: custom/pinned"));
    const sessions = opened.handle.sessions;
    sessions.setDefaultModel("openai/gpt-4o");
    const stream = stubs.scripted([assistantMessage("ok")]);
    const sessionId = await sessions.createSession(pinned.id);

    await send(sessionId);

    expect(stream.calls().at(-1)?.model).toMatchObject({ id: "pinned", provider: "custom" });
  });

  it("falls back to the global default when the per-agent model is stale", async () => {
    const stale = await createTestAgent(opened, TEST_AGENT_PROFILE.replace("tools:\n  - read_file", "tools:\n  - read_file\nmodel: custom/stale"));
    const sessions = opened.handle.sessions;
    sessions.setDefaultModel("openai/gpt-4o");
    const stream = stubs.scripted([assistantMessage("ok")]);
    const sessionId = await sessions.createSession(stale.id);

    stubs.unresolve("custom/stale");
    sessions.setDefaultModel("openai/gpt-4o");
    await send(sessionId);

    expect(stream.calls().at(-1)?.model).toMatchObject({ id: "gpt-4o", provider: "openai" });
  });

  it("exposes one shared run-config holder behind runConfig", () => {
    const sessions = opened.handle.sessions;

    sessions.setDefaultModel("openai/gpt-4o");
    sessions.setSampling({ temperature: 0.4 });
    sessions.setThinkingLevel("low");

    expect(sessions.runConfig.current()).toEqual({
      defaultModel: "openai/gpt-4o",
      sampling: { temperature: 0.4 },
      thinkingLevel: "low",
    });
  });
});

describe("SessionsService — lifecycle", () => {
  let opened: OpenedProject;
  let stubs: ModelStubs;
  let agentId: string;
  let otherAgentId: string;

  beforeEach(async () => {
    opened = await openTempProject({ existing: true, runConfig: { defaultModel: "openai/gpt-4o" } });
    stubs = stubModels(opened);
    agentId = (await createTestAgent(opened)).id;
    otherAgentId = (await createTestAgent(opened, OTHER_PROFILE)).id;
    stubs.scripted([assistantMessage("a1")]);
  });

  afterEach(async () => {
    stubs.restore();
    await closeProject(opened);
  });

  const sessions = () => opened.handle.sessions;
  const store = () => agentStore(opened, agentId).sessions;

  it("rejects createSession for an unknown agent", async () => {
    await expect(sessions().createSession("nobody")).rejects.toThrow('Agent profile "nobody" not found');
  });

  it("injects only the services it reads, so nothing else gates its activation or shutdown", () => {
    expect([...SessionsService.inject]).toEqual(["agents", "models"]);
  });

  it("hasActiveSession reflects create/destroy", async () => {
    const sessionId = await sessions().createSession(agentId);
    expect(sessions().hasActiveSession(sessionId)).toBe(true);
    await sessions().destroySession(sessionId);
    expect(sessions().hasActiveSession(sessionId)).toBe(false);
    await expect(sessions().destroySession(sessionId)).resolves.toBeUndefined();
  });

  it("restoreSession is idempotent for an already-active session", async () => {
    const sessionId = await sessions().createSession(agentId);
    const opens = stubs.stream.mock.calls.length;

    await expect(sessions().restoreSession(agentId, sessionId)).resolves.toBe(sessionId);

    expect(sessions().hasActiveSession(sessionId)).toBe(true);
    expect(stubs.stream.mock.calls.length).toBe(opens);
  });

  it("refuses to restore a published session under a different agent id", async () => {
    const sessionId = await sessions().createSession(agentId);

    await expect(sessions().restoreSession(otherAgentId, sessionId)).rejects.toBeInstanceOf(NotFoundError);
    expect((await sessions().getSession(agentId, sessionId))?.status).toBe("active");
  });

  it("releaseSession removes an idle runner and refuses one with a turn in flight", async () => {
    const gate = stubs.gated();
    const sessionId = await sessions().createSession(agentId);

    const run = sessions().sendMessage(sessionId, "hi", [], () => {});
    await vi.waitFor(() => expect(gate.started()).toBe(1));
    expect(sessions().releaseSession(sessionId)).toBe(false);
    expect(sessions().hasActiveSession(sessionId)).toBe(true);

    await sessions().abortSession(sessionId);
    await run;
    expect(sessions().releaseSession(sessionId)).toBe(true);
    expect(sessions().hasActiveSession(sessionId)).toBe(false);
    expect(sessions().releaseSession(sessionId)).toBe(false);
    expect(sessions().releaseSession("missing")).toBe(false);
  });

  it("restoreSession refuses an archived session", async () => {
    const sessionId = await sessions().createSession(agentId);
    await sessions().destroySession(sessionId);
    await store().archiveSession(sessionId);

    await expect(sessions().restoreSession(agentId, sessionId)).rejects.toBeInstanceOf(NotFoundError);
    expect(sessions().hasActiveSession(sessionId)).toBe(false);
  });

  it("does not resurrect a session archived while the restore is still initializing", async () => {
    const sessionId = await store().createSession();
    const readIndex = vi.spyOn(rawService(opened.handle.project), "readIndex");
    let release!: () => void;
    const holding = new Promise<void>((resolve) => {
      release = resolve;
    });
    readIndex.mockImplementation(async () => {
      await holding;
      return "";
    });

    const pending = sessions().restoreSession(agentId, sessionId);
    await vi.waitFor(() => expect(readIndex).toHaveBeenCalledTimes(1));
    await store().archiveSession(sessionId);
    release();

    await expect(pending).rejects.toBeInstanceOf(NotFoundError);
    expect(sessions().hasActiveSession(sessionId)).toBe(false);
  });

  it("restoreSession maps a closed agent store to NotFoundError", async () => {
    const sessionId = await store().createSession();
    await store().close();

    await expect(sessions().restoreSession(agentId, sessionId)).rejects.toBeInstanceOf(NotFoundError);
    expect(sessions().hasActiveSession(sessionId)).toBe(false);
  });

  it("restoreSession reports an unknown agent and an unknown session", async () => {
    await expect(sessions().restoreSession("nobody", "sid")).rejects.toThrow('Agent "nobody" not found');
    await expect(sessions().restoreSession(agentId, "missing")).rejects.toThrow('Session "missing" is not active');
  });

  it("restores a session created directly in the store without touching a consistent log", async () => {
    const sessionId = await store().createSession();
    await seedEvents(store(), sessionId, [userEvent("q1"), assistantEvent("a1"), { type: "turn/end", data: { reason: "completed" } }]);

    await expect(sessions().restoreSession(agentId, sessionId)).resolves.toBe(sessionId);

    expect(sessions().hasActiveSession(sessionId)).toBe(true);
    expect(await store().readEvents(sessionId)).toHaveLength(3);
  });

  it("evictAgent removes all sessions for that agent and keeps the others", async () => {
    const mine = await sessions().createSession(agentId);
    const theirs = await sessions().createSession(otherAgentId);

    await sessions().evictAgent(agentId);

    expect(sessions().hasActiveSession(mine)).toBe(false);
    expect(sessions().hasActiveSession(theirs)).toBe(true);
  });

  it("withdrawLastTurn delegates to the active session runner", async () => {
    const sessionId = await store().createSession();
    await seedEvents(store(), sessionId, [userEvent("q1"), assistantEvent("a1")]);
    await sessions().restoreSession(agentId, sessionId);

    await expect(sessions().withdrawLastTurn(sessionId)).resolves.toBe(0);

    expect((await store().readEvents(sessionId)).at(-1)).toMatchObject({ type: "turn/withdrawn", data: { seq: 0 } });
    expect(sessions().getTurnContext(sessionId).messages).toEqual([expect.objectContaining({ role: "system" })]);
  });

  it("withdrawLastTurn throws NotFoundError for an inactive session", async () => {
    await expect(sessions().withdrawLastTurn("missing")).rejects.toThrow(/No active session/);
  });

  it("routes sendMessage, retryLastTurn and getTurnContext to the active session only", async () => {
    const stream = stubs.scripted([assistantMessage("a1")]);
    const first = await sessions().createSession(agentId);
    const second = await sessions().createSession(agentId);
    const deltas: string[] = [];
    await sessions().sendMessage(first, "for the first", [], (event) => deltas.push(event.type));

    expect(deltas).toEqual([
      "agent_start",
      "turn_start",
      "message_start",
      "message_end",
      "message_start",
      "message_end",
      "turn_end",
      "agent_end",
    ]);
    expect(sessions().getTurnContext(first).sessionId).toBe(first);
    expect(sessions().getTurnContext(second).sessionId).toBe(second);
    expect(await sessions().getSessionHistory(agentId, second)).toEqual([]);
    expect(stream.calls()).toHaveLength(1);

    await expect(sessions().sendMessage("missing", "hi", [], () => {})).rejects.toThrow(/No active session/);
    await expect(sessions().retryLastTurn("missing", () => {})).rejects.toThrow(/No active session/);
    expect(() => sessions().getTurnContext("missing")).toThrow(/No active session/);
    await expect(sessions().resolveControlRequest("missing", "r1", {})).resolves.toBeUndefined();
    expect(() => sessions().abortSession("missing")).not.toThrow();
  });

  it("retryLastTurn rejects when the last assistant turn did not fail", async () => {
    const sessionId = await sessions().createSession(agentId);
    await sessions().sendMessage(sessionId, "hi", [], () => {});

    await expect(sessions().retryLastTurn(sessionId, () => {})).rejects.toThrow(/no failed assistant turn/);
  });

  it("removes every session when the project is disposed", async () => {
    const first = await sessions().createSession(agentId);
    const second = await sessions().createSession(otherAgentId);
    const service = sessions();

    await opened.handle.fiber.dispose();

    expect(service.hasActiveSession(first)).toBe(false);
    expect(service.hasActiveSession(second)).toBe(false);
    await expect(service.restoreSession(agentId, first)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("refuses a concurrent send while the first turn owns the session", async () => {
    const gate = stubs.gated();
    const sessionId = await sessions().createSession(agentId);

    const run = sessions().sendMessage(sessionId, "first", [], () => {});
    await vi.waitFor(() => expect(gate.started()).toBe(1));
    await expect(sessions().sendMessage(sessionId, "second", [], () => {})).rejects.toThrow(/turn in progress/);
    await expect(sessions().retryLastTurn(sessionId, () => {})).rejects.toThrow(/turn in progress/);
    await expect(sessions().withdrawLastTurn(sessionId)).rejects.toThrow(/turn in progress/);
    expect((await store().readEvents(sessionId)).filter((event) => event.type === "user/message")).toHaveLength(1);

    await sessions().abortSession(sessionId);
    await run;
    expect((await store().readEvents(sessionId)).filter((event) => event.type === "user/message")).toHaveLength(1);
    expect((await store().readEvents(sessionId)).at(-1)).toMatchObject({ type: "turn/end", data: { reason: "aborted" } });
  });

  it("releases ownership when the event sink fails the run so the next send can proceed", async () => {
    const sessionId = await sessions().createSession(agentId);
    const stream = stubs.scripted([assistantMessage("recovered")]);

    const failing = (): void => {
      throw new Error("ws notify boom");
    };
    await expect(sessions().sendMessage(sessionId, "boom", [], failing)).rejects.toThrow("ws notify boom");
    expect((await store().readEvents(sessionId)).map((event) => event.type)).toEqual(["user/message", "turn/start"]);

    await expect(sessions().sendMessage(sessionId, "ok", [], () => {})).resolves.toBeUndefined();
    expect(stream.calls()).toHaveLength(1);
    expect((await store().readEvents(sessionId)).at(-1)).toMatchObject({ type: "turn/end", data: { reason: "completed" } });
  });

  it("keeps serving the session when the provider stream fails inside pi, so a retry is possible", async () => {
    stubs.streamFn((() => {
      throw new Error("stream factory boom");
    }) as unknown as StreamFn);
    const sessionId = await sessions().createSession(agentId);

    await expect(sessions().sendMessage(sessionId, "boom", [], () => {})).resolves.toBeUndefined();
    expect((await store().readEvents(sessionId)).at(-1)).toMatchObject({ type: "turn/end", data: { reason: "error" } });

    stubs.scripted([assistantMessage("retried")]);
    await sessions().retryLastTurn(sessionId, () => {});
    expect((await store().readEvents(sessionId)).at(-1)).toMatchObject({ type: "turn/end", data: { reason: "completed" } });
    expect(await sessions().getSessionHistory(agentId, sessionId)).toEqual([
      expect.objectContaining({ role: "user" }),
      expect.objectContaining({ role: "assistant", content: [{ type: "text", text: "retried" }] }),
    ]);
  });

  it("evicts the live runner when a streaming event persist fails so subsequent restore reloads clean disk state", async () => {
    const sessionId = await sessions().createSession(agentId);
    const realAppend = store().appendEvents.bind(store());
    const spy = vi.spyOn(store(), "appendEvents").mockImplementation(async (id, events, version) => {
      if (events.some((event) => event.type === "assistant/message")) {
        throw new Error("EIO: disk full");
      }
      await realAppend(id, events, version);
    });

    await expect(sessions().sendMessage(sessionId, "hi", [], () => {})).rejects.toThrow(/EIO: disk full/);
    expect(sessions().hasActiveSession(sessionId)).toBe(false);

    spy.mockRestore();
    await sessions().restoreSession(agentId, sessionId);
    expect(sessions().hasActiveSession(sessionId)).toBe(true);
    expect((await store().readEvents(sessionId)).map((event) => event.type)).toEqual([
      "user/message",
      "turn/start",
      "turn/end",
    ]);
  });
});

describe("SessionsService — event facade and status", () => {
  let opened: OpenedProject;
  let stubs: ModelStubs;
  let agentId: string;

  beforeEach(async () => {
    opened = await openTempProject({ existing: true, runConfig: { defaultModel: "openai/gpt-4o" } });
    stubs = stubModels(opened);
    agentId = (await createTestAgent(opened)).id;
    stubs.scripted([assistantMessage("a1")]);
  });

  afterEach(async () => {
    stubs.restore();
    await closeProject(opened);
  });

  const sessions = () => opened.handle.sessions;
  const store = () => agentStore(opened, agentId).sessions;

  const seedSession = async (): Promise<{ sessionId: string }> => {
    const sessionId = await store().createSession();
    await seedEvents(store(), sessionId, [userEvent("q1"), assistantEvent("a1"), { type: "turn/end", data: { reason: "completed" } }]);
    return { sessionId };
  };

  it("reads the event tail from memory while the session is active", async () => {
    const { sessionId } = await seedSession();
    await sessions().restoreSession(agentId, sessionId);

    const tail = await sessions().readSessionEventsAfter(agentId, sessionId, 0, 10);
    expect(tail.map((e) => [e.type, e.seq])).toEqual([
      ["assistant/message", 1],
      ["turn/end", 2],
    ]);
    expect(await sessions().getSessionLastSeq(agentId, sessionId)).toBe(2);
  });

  it("falls back to the store after the session is destroyed", async () => {
    const { sessionId } = await seedSession();
    await sessions().restoreSession(agentId, sessionId);
    await sessions().destroySession(sessionId);

    const tail = await sessions().readSessionEventsAfter(agentId, sessionId, 0, 10);
    expect(tail.map((e) => e.seq)).toEqual([1, 2]);
    expect(await sessions().getSessionLastSeq(agentId, sessionId)).toBe(2);
  });

  it("reports -1 for a session with no events and the live tail once a turn ran", async () => {
    const sessionId = await sessions().createSession(agentId);
    expect(await sessions().getSessionLastSeq(agentId, sessionId)).toBe(-1);

    await sessions().sendMessage(sessionId, "hi", [], () => {});

    expect(await sessions().getSessionLastSeq(agentId, sessionId)).toBe(3);
    expect((await sessions().readSessionEventsAfter(agentId, sessionId, 1, 10)).map((e) => e.type)).toEqual([
      "assistant/message",
      "turn/end",
    ]);
  });

  it("throws NotFoundError on reads for an unknown agent when the session is not live", async () => {
    await expect(sessions().readSessionEventsAfter("nobody", "sid", 0, 10)).rejects.toThrow('Agent "nobody" not found');
    await expect(sessions().getSessionLastSeq("nobody", "sid")).rejects.toThrow('Agent "nobody" not found');
  });

  it("delivers appended events to multiple subscribers", async () => {
    const { sessionId } = await seedSession();
    await sessions().restoreSession(agentId, sessionId);

    const first: Array<{ type: string; seq: number }> = [];
    const second: Array<{ type: string; seq: number }> = [];
    const unsubscribeFirst = sessions().subscribeSessionEvents(sessionId, (event) => {
      first.push({ type: event.type, seq: event.seq });
    });
    sessions().subscribeSessionEvents(sessionId, (event) => {
      second.push({ type: event.type, seq: event.seq });
    });

    await sessions().withdrawLastTurn(sessionId);
    expect(first).toEqual([{ type: "turn/withdrawn", seq: 3 }]);
    expect(second).toEqual([{ type: "turn/withdrawn", seq: 3 }]);
    unsubscribeFirst!();
    await sessions().sendMessage(sessionId, "after unsubscribe", [], () => {});
    expect(first).toHaveLength(1);
    expect(second.length).toBeGreaterThan(1);
  });

  it("returns null when subscribing to an inactive session", () => {
    expect(sessions().subscribeSessionEvents("missing", () => {})).toBeNull();
  });

  it("returns in-memory status for a live session", async () => {
    const sessionId = await sessions().createSession(agentId);
    await sessions().sendMessage(sessionId, "hi", [], () => {});

    expect(await sessions().getSessionStatus(agentId, sessionId)).toEqual({
      currentTokens: 15,
      contextWindowLimit: CONTEXT_WINDOW,
      cacheHitRate: 0,
      turnInputTokens: 10,
      turnCacheReadTokens: 0,
      turnCacheWriteTokens: 0,
      turnOutputTokens: 5,
      userMessageCount: 1,
      messageCount: 2,
      running: false,
    });
  });

  it("computes status from persisted history for a non-live session", async () => {
    const sessionId = await sessions().createSession(agentId);
    await sessions().destroySession(sessionId);
    await seedEvents(store(), sessionId, [assistantEvent("hi", { usage: { totalTokens: 999 } })]);
    expect(sessions().hasActiveSession(sessionId)).toBe(false);

    sessions().setDefaultModel("p/m");
    const status = await sessions().getSessionStatus(agentId, sessionId);

    expect(status).toEqual({
      currentTokens: 999,
      contextWindowLimit: CONTEXT_WINDOW,
      cacheHitRate: null,
      turnInputTokens: null,
      turnCacheReadTokens: null,
      turnCacheWriteTokens: null,
      turnOutputTokens: null,
      userMessageCount: 0,
      messageCount: 1,
      running: false,
    });
  });

  it("reports running: true while a turn is in flight and false after completion", async () => {
    const sessionId = await sessions().createSession(agentId);
    let statusDuringTurn: Promise<{ running: boolean }> | null = null;
    await sessions().sendMessage(sessionId, "hi", [], () => {
      if (!statusDuringTurn) {
        statusDuringTurn = sessions().getSessionStatus(agentId, sessionId);
      }
    });
    expect(statusDuringTurn).not.toBeNull();
    expect((await statusDuringTurn!).running).toBe(true);
    expect((await sessions().getSessionStatus(agentId, sessionId)).running).toBe(false);
  });

  it("throws NotFoundError for an unknown agent or session on the non-live path", async () => {
    await expect(sessions().getSessionStatus("nope", "sid")).rejects.toThrow(/Agent "nope" not found/);
    await expect(sessions().getSessionStatus(agentId, "missing-sid")).rejects.toThrow(/Session "missing-sid" not found/);
  });

  it("dispatches session/event scoped to the session with the service as thisArg and persists every event", async () => {
    const service = sessions();
    const sessionId = await service.createSession(agentId);
    const observed: Array<{ type: string; seq: number; thisIsService: boolean }> = [];
    opened.handle.ctx.on("session/event", function (this: unknown, _scope, event) {
      observed.push({
        type: event.type,
        seq: event.seq,
        thisIsService: unwrap(this) === unwrap(service),
      });
    });
    const scopes: unknown[] = [];
    opened.handle.ctx.on("session/event", (scope) => scopes.push({ agentId: scope.agentId, sessionId: scope.sessionId }));

    await service.sendMessage(sessionId, "hi", [], () => {});

    expect(observed.map((entry) => `${entry.seq}:${entry.type}`)).toEqual([
      "0:user/message",
      "1:turn/start",
      "2:assistant/message",
      "3:turn/end",
    ]);
    expect(observed.every((entry) => entry.thisIsService)).toBe(true);
    expect(scopes).toEqual(Array.from({ length: 4 }, () => ({ agentId, sessionId })));
    expect((await store().readEvents(sessionId)).map((event) => `${event.seq}:${event.type}`)).toEqual([
      "0:user/message",
      "1:turn/start",
      "2:assistant/message",
      "3:turn/end",
    ]);
  });

  it("does not dispatch session/event for a write the store rejects", async () => {
    const sessionId = await sessions().createSession(agentId);
    const observed: string[] = [];
    opened.handle.ctx.on("session/event", (_scope, event) => observed.push(`${event.seq}:${event.type}`));
    await sessions().sendMessage(sessionId, "hi", [], () => {});

    const appendEvents = store().appendEvents.bind(store());
    const appendSpy = vi.spyOn(store(), "appendEvents").mockImplementation(async (id, events, version) => {
      if (events.some((event) => event.type === "turn/withdrawn")) throw new Error("EIO: disk full");
      await appendEvents(id, events, version);
    });
    await expect(sessions().withdrawLastTurn(sessionId)).rejects.toThrow(/EIO/);
    expect(observed).toEqual(["0:user/message", "1:turn/start", "2:assistant/message", "3:turn/end"]);
    expect(await sessions().getSessionLastSeq(agentId, sessionId)).toBe(3);

    appendSpy.mockRestore();
    await expect(sessions().withdrawLastTurn(sessionId)).resolves.toBe(0);
    expect(observed.at(-1)).toBe("4:turn/withdrawn");
  });

  it("evicts the active session runner when withdrawLastTurn hits ConflictError", async () => {
    const sessionId = await sessions().createSession(agentId);
    await sessions().sendMessage(sessionId, "hi", [], () => {});
    expect(sessions().hasActiveSession(sessionId)).toBe(true);

    const appendSpy = vi.spyOn(store(), "appendEvents").mockRejectedValueOnce(new ConflictError("stale writer"));
    await expect(sessions().withdrawLastTurn(sessionId)).rejects.toBeInstanceOf(ConflictError);
    expect(sessions().hasActiveSession(sessionId)).toBe(false);
    appendSpy.mockRestore();
  });

  it("keeps the fact path alive when a session/event listener throws and logs the failure as error", async () => {
    stubs.restore();
    await closeProject(opened);
    const entries: LogEntry[] = [];
    const root = await createTempProject();
    const host = await createAgentHost({ logger: createRecordingLogger(entries) });
    const handle = await openProject(host.ctx, { projectRoot: root, storage: makeStorage(root) });
    opened = { root, host, handle };
    stubs = stubModels(opened);
    const agent = await createTestAgent(opened);
    stubs.scripted([assistantMessage("a1")]);
    handle.sessions.setDefaultModel("openai/gpt-4o");
    const sessionId = await handle.sessions.createSession(agent.id);
    handle.ctx.on("session/event", () => {
      throw new Error("observer boom");
    });
    handle.ctx.on("session/event", (_scope, event) => observed.push(event.type));
    const observed: string[] = [];

    await expect(handle.sessions.sendMessage(sessionId, "hi", [], () => {})).resolves.toBeUndefined();

    expect(observed).toEqual(["user/message", "turn/start", "assistant/message", "turn/end"]);
    expect(await handle.sessions.getSessionLastSeq(agent.id, sessionId)).toBe(3);
    await vi.waitFor(() =>
      expect(entries.some((entry) => entry.level === "error" && entry.text.includes("observer boom"))).toBe(true),
    );
    expect(entries.some((entry) => entry.level === "warn" && entry.text.includes("observer boom"))).toBe(false);
  });

  it("dispatches session/closed once when an idle session is released", async () => {
    const sessionId = await sessions().createSession(agentId);
    const closed: unknown[] = [];
    opened.handle.ctx.on("session/closed", (scope) => closed.push({ agentId: scope.agentId, sessionId: scope.sessionId }));

    expect(sessions().releaseSession(sessionId)).toBe(true);

    await vi.waitFor(() => expect(closed).toEqual([{ agentId, sessionId }]));
  });
});

describe("SessionsService — agent hot-reload", () => {
  let opened: OpenedProject;
  let stubs: ModelStubs;
  let agentId: string;
  let otherAgentId: string;

  const UPDATED_CONTENT = `---
name: Test Agent
tools:
  - read_file
---

Reloaded prompt body.`;

  beforeEach(async () => {
    opened = await openTempProject({ existing: true, runConfig: { defaultModel: "openai/gpt-4o" } });
    stubs = stubModels(opened);
    agentId = (await createTestAgent(opened)).id;
    otherAgentId = (await createTestAgent(opened, OTHER_PROFILE)).id;
    stubs.scripted([assistantMessage("ok")]);
  });

  afterEach(async () => {
    stubs.restore();
    await closeProject(opened);
  });

  const sessions = () => opened.handle.sessions;
  const promptOf = (sessionId: string) => sessions().getTurnContext(sessionId).systemPrompt;

  it("defers the reload of a live session until its next send", async () => {
    const sessionId = await sessions().createSession(agentId);
    expect(promptOf(sessionId)).toContain("Test agent for sessions.");

    await opened.handle.agents.update(agentId, UPDATED_CONTENT);

    expect(promptOf(sessionId)).toContain("Test agent for sessions.");
    await sessions().sendMessage(sessionId, "hi", [], () => {});
    expect(promptOf(sessionId)).toContain("Reloaded prompt body.");
    expect(promptOf(sessionId)).not.toContain("Test agent for sessions.");
  });

  it("marks all live sessions sharing the updated agent", async () => {
    const first = await sessions().createSession(agentId);
    const second = await sessions().createSession(agentId);

    await opened.handle.agents.update(agentId, UPDATED_CONTENT);
    await sessions().sendMessage(first, "hi", [], () => {});
    await sessions().sendMessage(second, "hi", [], () => {});

    expect(promptOf(first)).toContain("Reloaded prompt body.");
    expect(promptOf(second)).toContain("Reloaded prompt body.");
  });

  it("does not mark sessions belonging to a different agent", async () => {
    const target = await sessions().createSession(agentId);
    const other = await sessions().createSession(otherAgentId);

    await opened.handle.agents.update(agentId, UPDATED_CONTENT);
    await sessions().sendMessage(other, "hi", [], () => {});

    expect(promptOf(target)).toContain("Test agent for sessions.");
    expect(promptOf(other)).toContain("Other Agent");
  });

  it("does not mark sessions on agent creation", async () => {
    const sessionId = await sessions().createSession(agentId);
    const readIndex = vi.spyOn(rawService(opened.handle.project), "readIndex");
    await createTestAgent(opened, OTHER_PROFILE);
    await sessions().sendMessage(sessionId, "hi", [], () => {});

    expect(readIndex).not.toHaveBeenCalled();
    expect(promptOf(sessionId)).toContain("Test agent for sessions.");
  });

  it("picks up a model pinned by the profile on the next send", async () => {
    const sessionId = await sessions().createSession(agentId);
    const stream = stubs.scripted([assistantMessage("ok")]);

    await opened.handle.agents.update(
      agentId,
      TEST_AGENT_PROFILE.replace("tools:\n  - read_file", "tools:\n  - read_file\nmodel: custom/after-reload"),
    );
    await sessions().sendMessage(sessionId, "hi", [], () => {});

    expect(stream.calls().at(-1)?.model).toMatchObject({ id: "after-reload", provider: "custom" });
  });
});

describe("SessionsService — createSession title", () => {
  let opened: OpenedProject;

  beforeEach(async () => {
    opened = await openTempProject({ existing: true });
  });

  afterEach(async () => {
    await closeProject(opened);
  });

  const find = async (agentId: string, sessionId: string) =>
    (await opened.handle.sessions.listSessions(agentId)).find((s) => s.id === sessionId);

  it("persists the title on the created session", async () => {
    const agent = await createTestAgent(opened);
    const sessionId = await opened.handle.sessions.createSession(agent.id, undefined, "Trip Plan");

    expect(await find(agent.id, sessionId)).toMatchObject({ title: "Trip Plan", source: "manual" });
  });

  it("keeps the title unset when not provided", async () => {
    const agent = await createTestAgent(opened);
    const sessionId = await opened.handle.sessions.createSession(agent.id);

    expect((await find(agent.id, sessionId))?.title).toBeUndefined();
  });

  it("keeps source and title independent", async () => {
    const agent = await createTestAgent(opened);
    const sessionId = await opened.handle.sessions.createSession(agent.id, "triggered", "Named");

    expect(await find(agent.id, sessionId)).toMatchObject({ title: "Named", source: "triggered" });
  });
});

describe("SessionsService — concurrent restore (single-flight)", () => {
  let opened: OpenedProject;
  let stubs: ModelStubs;
  let agentId: string;
  let otherAgentId: string;
  let readIndex: ReturnType<typeof vi.spyOn>;
  let release: () => void;
  let holding: Promise<void>;

  beforeEach(async () => {
    opened = await openTempProject({ existing: true, runConfig: { defaultModel: "openai/gpt-4o" } });
    stubs = stubModels(opened);
    agentId = (await createTestAgent(opened)).id;
    otherAgentId = (await createTestAgent(opened, OTHER_PROFILE)).id;
    readIndex = vi.spyOn(rawService(opened.handle.project), "readIndex");
  });

  afterEach(async () => {
    release?.();
    readIndex.mockRestore();
    stubs.restore();
    await closeProject(opened);
  });

  const sessions = () => opened.handle.sessions;
  const seedColdSession = (id = agentId): Promise<string> => agentStore(opened, id).sessions.createSession();

  const holdReads = (hold: (call: number) => boolean = () => true): void => {
    holding = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    readIndex.mockImplementation(async () => {
      calls += 1;
      if (hold(calls)) await holding;
      return "";
    });
  };

  it("concurrent restores of a cold session share one initialization and publish one runner", async () => {
    const sessionId = await seedColdSession();
    holdReads();

    const first = sessions().restoreSession(agentId, sessionId);
    const second = sessions().restoreSession(agentId, sessionId);
    await vi.waitFor(() => expect(readIndex).toHaveBeenCalledTimes(1));
    release();
    await expect(first).resolves.toBe(sessionId);
    await expect(second).resolves.toBe(sessionId);

    expect(readIndex).toHaveBeenCalledTimes(1);
    expect(stubs.stream).toHaveBeenCalledTimes(1);
    await expect(sessions().restoreSession(agentId, sessionId)).resolves.toBe(sessionId);
    expect(readIndex).toHaveBeenCalledTimes(1);
  });

  it("rejects every waiter with the same failure when initialization fails, and a retry initializes fresh", async () => {
    const sessionId = await seedColdSession();
    readIndex.mockRejectedValueOnce(new Error("EISDIR: illegal operation on a directory"));

    const first = sessions().restoreSession(agentId, sessionId);
    const second = sessions().restoreSession(agentId, sessionId);
    const [firstError, secondError] = await Promise.all([
      first.then(
        () => undefined,
        (err: unknown) => err,
      ),
      second.then(
        () => undefined,
        (err: unknown) => err,
      ),
    ]);

    expect((secondError as Error).message).toMatch(/EISDIR/);
    expect(firstError).toBe(secondError);
    expect(sessions().hasActiveSession(sessionId)).toBe(false);

    await expect(sessions().restoreSession(agentId, sessionId)).resolves.toBe(sessionId);
    expect(readIndex).toHaveBeenCalledTimes(2);
    expect(sessions().hasActiveSession(sessionId)).toBe(true);
  });

  it("restores independent sessions in parallel without global serialization", async () => {
    const heldSession = await seedColdSession();
    const freeSession = await seedColdSession();
    holdReads((call) => call === 1);

    const held = sessions().restoreSession(agentId, heldSession);
    await vi.waitFor(() => expect(readIndex).toHaveBeenCalledTimes(1));
    await expect(sessions().restoreSession(agentId, freeSession)).resolves.toBe(freeSession);
    expect(sessions().hasActiveSession(freeSession)).toBe(true);
    expect(sessions().hasActiveSession(heldSession)).toBe(false);

    release();
    await expect(held).resolves.toBe(heldSession);
    expect(sessions().hasActiveSession(heldSession)).toBe(true);
  });

  it("destroySession during initialization discards the runner and fails all waiters; a later retry can publish", async () => {
    const sessionId = await seedColdSession();
    holdReads();

    const first = sessions().restoreSession(agentId, sessionId);
    const second = sessions().restoreSession(agentId, sessionId);
    await vi.waitFor(() => expect(readIndex).toHaveBeenCalledTimes(1));
    const destroying = sessions().destroySession(sessionId);
    const joinedDuringInvalidWindow = sessions().restoreSession(agentId, sessionId);
    release();

    await expect(first).rejects.toBeInstanceOf(NotFoundError);
    await expect(second).rejects.toBeInstanceOf(NotFoundError);
    await expect(joinedDuringInvalidWindow).rejects.toBeInstanceOf(NotFoundError);
    await destroying;
    expect(sessions().hasActiveSession(sessionId)).toBe(false);

    await expect(sessions().restoreSession(agentId, sessionId)).resolves.toBe(sessionId);
    expect(sessions().hasActiveSession(sessionId)).toBe(true);
  });

  it("evictAgent during initialization discards pending restores of that agent only", async () => {
    const evictedSession = await seedColdSession();
    const otherSession = await seedColdSession(otherAgentId);
    holdReads();

    const evicted = sessions().restoreSession(agentId, evictedSession);
    const untouched = sessions().restoreSession(otherAgentId, otherSession);
    await vi.waitFor(() => expect(readIndex).toHaveBeenCalledTimes(2));
    const evicting = sessions().evictAgent(agentId);
    release();

    await expect(evicted).rejects.toBeInstanceOf(NotFoundError);
    await evicting;
    await expect(untouched).resolves.toBe(otherSession);
    expect(sessions().hasActiveSession(evictedSession)).toBe(false);
    expect(sessions().hasActiveSession(otherSession)).toBe(true);
  });

  it("a restore for a different agent neither joins nor disturbs an in-flight restore", async () => {
    const sessionId = await seedColdSession();
    holdReads();

    const owner = sessions().restoreSession(agentId, sessionId);
    await vi.waitFor(() => expect(readIndex).toHaveBeenCalledTimes(1));
    await expect(sessions().restoreSession(otherAgentId, sessionId)).rejects.toBeInstanceOf(NotFoundError);

    release();
    await expect(owner).resolves.toBe(sessionId);
    expect(sessions().hasActiveSession(sessionId)).toBe(true);
    expect(sessions().getTurnContext(sessionId).systemPrompt).toContain("Test Agent");
  });

  it("archiving the session during initialization rejects all joined waiters", async () => {
    const sessionId = await seedColdSession();
    holdReads();

    const first = sessions().restoreSession(agentId, sessionId);
    const second = sessions().restoreSession(agentId, sessionId);
    await vi.waitFor(() => expect(readIndex).toHaveBeenCalledTimes(1));
    await agentStore(opened, agentId).sessions.archiveSession(sessionId);
    release();

    await expect(first).rejects.toBeInstanceOf(NotFoundError);
    await expect(second).rejects.toBeInstanceOf(NotFoundError);
    expect(sessions().hasActiveSession(sessionId)).toBe(false);
  });
});

describe("SessionsService — session catalog", () => {
  let opened: OpenedProject;
  let agentA: AgentProfile;
  let agentB: AgentProfile;

  const seed = async (agentId: string, count: number): Promise<string[]> => {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      ids.push(await agentStore(opened, agentId).sessions.createSession(`s-${agentId}-${i}`));
    }
    return ids;
  };

  beforeEach(async () => {
    opened = await openTempProject({ existing: true });
    agentA = await createTestAgent(opened, TEST_AGENT_PROFILE.replace("Test Agent", "Agent A"));
    agentB = await createTestAgent(opened, TEST_AGENT_PROFILE.replace("Test Agent", "Agent B"));
  });

  afterEach(async () => {
    await closeProject(opened);
  });

  const sessions = () => opened.handle.sessions;

  it("returns an empty catalog for a project without sessions", async () => {
    const result = await sessions().listProjectSessions(10);
    expect(result.sessions).toEqual([]);
    expect(result.byAgent).toEqual({});
  });

  it("merges sessions across agents ordered by updatedAt DESC then id DESC", async () => {
    const aIds = await seed(agentA.id, 2);
    const bIds = await seed(agentB.id, 2);
    const fetched = await Promise.all(
      [...aIds, ...bIds].map(
        async (id) => (await sessions().getSession(agentA.id, id)) ?? (await sessions().getSession(agentB.id, id))!,
      ),
    );
    const all = fetched.sort((x, y) => y.updatedAt - x.updatedAt || (y.id < x.id ? -1 : y.id > x.id ? 1 : 0));

    const result = await sessions().listProjectSessions(10);

    expect(result.sessions).toHaveLength(4);
    expect(result.sessions.map((session) => session.id)).toEqual(all.map((session) => session.id));
    result.sessions.forEach((current, index) => {
      if (index === 0) return;
      const prev = result.sessions[index - 1];
      expect(prev.updatedAt > current.updatedAt || (prev.updatedAt === current.updatedAt && prev.id > current.id)).toBe(true);
    });
  });

  it("caps each agent at perPage and reports hasMore with loaded counts", async () => {
    await seed(agentA.id, 3);
    await seed(agentB.id, 1);

    const result = await sessions().listProjectSessions(2);

    expect(result.sessions).toHaveLength(3);
    expect(result.byAgent[agentA.id]).toEqual({ hasMore: true, loaded: 2 });
    expect(result.byAgent[agentB.id]).toEqual({ hasMore: false, loaded: 1 });
  });

  it("omits agents without sessions from byAgent", async () => {
    await seed(agentA.id, 1);

    const result = await sessions().listProjectSessions(10);

    expect(result.byAgent[agentA.id]).toEqual({ hasMore: false, loaded: 1 });
    expect(Object.keys(result.byAgent)).toEqual([agentA.id]);
  });

  it("clamps perPage below one to one", async () => {
    await seed(agentA.id, 2);

    const result = await sessions().listProjectSessions(0);

    expect(result.byAgent[agentA.id]).toEqual({ hasMore: true, loaded: 1 });
  });

  it("does not leak sessions of unknown agents", async () => {
    const result = await sessions().listProjectSessions(10);
    expect(await sessions().listSessions("no-such-agent")).toEqual([]);
    expect(await sessions().listSessionsPage("no-such-agent", 10, 0)).toEqual({ items: [], hasMore: false });
    expect(await sessions().getSession("no-such-agent", "sid")).toBeNull();
    expect(await sessions().getSessionHistory("no-such-agent", "sid")).toEqual([]);
    expect(await sessions().getRecentSessionHistory("no-such-agent", "sid", 10)).toEqual({ entries: [], hasMore: false, oldestId: null });
    expect(result.byAgent["no-such-agent"]).toBeUndefined();
  });

  it("lists and pages the sessions of one agent", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push(await sessions().createSession(agentA.id));

    expect((await sessions().listSessions(agentA.id)).map((session) => session.id).sort()).toEqual([...ids].sort());
    expect(await sessions().listSessionsPage(agentA.id, 2, 0)).toMatchObject({ hasMore: true });
    expect((await sessions().listSessionsPage(agentA.id, 2, 0)).items).toHaveLength(2);
    expect((await sessions().listSessionsPage(agentA.id, 2, 2)).hasMore).toBe(false);
    expect(await sessions().getSession(agentA.id, ids[0])).toMatchObject({ id: ids[0], agentId: agentA.id, status: "active" });
    expect(await sessions().getSession(agentB.id, ids[0])).toBeNull();
  });

  it("renames an existing session and returns the updated session", async () => {
    const sessionId = await sessions().createSession(agentA.id, undefined, "Old");
    const before = (await sessions().getSession(agentA.id, sessionId))!;

    const updated = await sessions().renameSession(agentA.id, sessionId, "  New Title  ");

    expect((await sessions().getSession(agentA.id, sessionId))?.title).toBe("New Title");
    expect(updated).toEqual({ ...before, title: "New Title" });
  });

  it("rejects rename with an empty or oversized title, or for a missing agent or session", async () => {
    const sessionId = await sessions().createSession(agentA.id);

    await expect(sessions().renameSession(agentA.id, sessionId, "   ")).rejects.toThrow("title is required");
    await expect(sessions().renameSession(agentA.id, sessionId, "a".repeat(81))).rejects.toThrow("title must be 80 characters or less");
    await expect(sessions().renameSession("ghost", sessionId, "t")).rejects.toThrow('Agent "ghost" not found');
    await expect(sessions().renameSession(agentA.id, "missing", "t")).rejects.toThrow('Session "missing" not found');
  });

  it("forwards session store changes as session/updated", async () => {
    const seen: Array<{ agentId: string; sessionId: string; action: string }> = [];
    opened.handle.ctx.on("session/updated", (change) => seen.push(change));

    const sessionId = await sessions().createSession(agentA.id, undefined, "Named");
    await sessions().renameSession(agentA.id, sessionId, "Renamed");
    await agentStore(opened, agentA.id).sessions.archiveSession(sessionId);

    expect(seen).toEqual([
      { agentId: agentA.id, sessionId, action: "created" },
      { agentId: agentA.id, sessionId, action: "updated" },
      { agentId: agentA.id, sessionId, action: "deleted" },
    ]);
  });

  it("merges search hits across agents sorted by time desc, attaches agentId and slices to limit", async () => {
    const seedMessage = async (agentId: string, time: number, text: string): Promise<void> => {
      const sessionId = await agentStore(opened, agentId).sessions.createSession(`s-${time}`);
      await agentStore(opened, agentId).sessions.appendEvents(
        sessionId,
        [{ type: "user/message", seq: 0, time, data: { message: { role: "user", content: text, timestamp: time } } }],
        1,
      );
    };
    await seedMessage(agentA.id, 100, "needle from A");
    await seedMessage(agentB.id, 200, "needle from B");
    await seedMessage(agentA.id, 300, "unrelated");

    const hits = await sessions().searchProjectMessages("needle", 50);
    expect(hits.map((hit) => [hit.agentId, hit.snippet])).toEqual([
      [agentB.id, "needle from B"],
      [agentA.id, "needle from A"],
    ]);
    expect(await sessions().searchProjectMessages("   ", 50)).toEqual([]);
    expect(await sessions().searchProjectMessages("needle", 1)).toHaveLength(1);
  });
});

describe("SessionsService — event-backed session reads", () => {
  let opened: OpenedProject;
  let agent: AgentProfile;

  beforeEach(async () => {
    opened = await openTempProject({ existing: true });
    agent = await createTestAgent(opened);
  });

  afterEach(async () => {
    await closeProject(opened);
  });

  const setup = async (events: ReadonlyArray<SeedEvent>): Promise<string> => {
    const store = agentStore(opened, agent.id).sessions;
    const sessionId = await store.createSession();
    await seedEvents(store, sessionId, events);
    return sessionId;
  };

  it("pages only folded message entries", async () => {
    const sessionId = await setup([userEvent("q"), { type: "turn/start", data: {} }, assistantEvent("a"), { type: "turn/end", data: { reason: "completed" } }]);

    expect(await opened.handle.sessions.getRecentSessionHistory(agent.id, sessionId, 10)).toEqual({
      entries: [
        { id: 0, message: expect.objectContaining({ role: "user" }) },
        { id: 2, message: expect.objectContaining({ role: "assistant" }) },
      ],
      hasMore: false,
      oldestId: 0,
    });
  });

  it("slices by message count, honors the before cursor exclusively, and reports hasMore", async () => {
    const sessionId = await setup([userEvent("u0"), userEvent("u1"), assistantEvent("a2"), userEvent("u3"), assistantEvent("a4")]);
    const history = (
      sessionId: string,
      limit: number,
      beforeId?: number,
    ): ReturnType<OpenedProject["handle"]["sessions"]["getRecentSessionHistory"]> =>
      opened.handle.sessions.getRecentSessionHistory(agent.id, sessionId, limit, beforeId);

    const firstPage = await history(sessionId, 2);
    expect(firstPage.entries.map((e) => e.id)).toEqual([3, 4]);
    expect(firstPage.hasMore).toBe(true);
    expect(firstPage.oldestId).toBe(3);

    const nextPage = await history(sessionId, 2, firstPage.oldestId!);
    expect(nextPage.entries.map((e) => e.id)).toEqual([1, 2]);
    expect(nextPage.hasMore).toBe(true);

    const thirdPage = await history(sessionId, 2, nextPage.oldestId!);
    expect(thirdPage.entries.map((e) => e.id)).toEqual([0]);
    expect(thirdPage.hasMore).toBe(false);
    expect(thirdPage.oldestId).toBe(0);

    const lastPage = await history(sessionId, 2, thirdPage.oldestId!);
    expect(lastPage).toEqual({ entries: [], hasMore: false, oldestId: null });
  });

  it("carries trigger metadata on history entries", async () => {
    const sessionId = await setup([
      { type: "user/message", data: { message: { role: "user", content: "q", timestamp: 1 }, source: "triggered", triggerName: "daily" } },
      assistantEvent("a"),
    ]);

    expect((await opened.handle.sessions.getRecentSessionHistory(agent.id, sessionId, 10)).entries).toEqual([
      { id: 0, message: expect.objectContaining({ role: "user" }), source: "triggered", triggerName: "daily" },
      { id: 1, message: expect.objectContaining({ role: "assistant" }) },
    ]);
  });

  it("extends the page head past orphan toolResults on the event path", async () => {
    const sessionId = await setup([
      userEvent("u0"),
      {
        type: "assistant/message",
        data: {
          message: { role: "assistant", content: [{ type: "toolCall", id: "tc1", name: "t" }], timestamp: 2 } as never,
        },
      },
      {
        type: "tool/result",
        data: { message: { role: "toolResult", toolCallId: "tc1", toolName: "t", content: [{ type: "text", text: "r1" }], isError: false, timestamp: 3 } },
      },
      {
        type: "tool/result",
        data: { message: { role: "toolResult", toolCallId: "tc2", toolName: "t", content: [{ type: "text", text: "r2" }], isError: false, timestamp: 3 } },
      },
    ]);

    const result = await opened.handle.sessions.getRecentSessionHistory(agent.id, sessionId, 2);
    expect(result.entries.map((e) => (e.message as { role: string }).role)).toEqual(["assistant", "toolResult", "toolResult"]);
    expect(result.hasMore).toBe(true);
    expect(result.oldestId).toBe(1);
  });

  it("returns the full history as folded messages and an empty list for unknown agents", async () => {
    const sessionId = await setup([userEvent("q"), assistantEvent("a")]);

    expect(await opened.handle.sessions.getSessionHistory(agent.id, sessionId)).toEqual([
      expect.objectContaining({ role: "user" }),
      expect.objectContaining({ role: "assistant" }),
    ]);
    expect(await opened.handle.sessions.getSessionHistory("ghost", sessionId)).toEqual([]);
  });

  it("invalidates the fold cache on event count change and keeps cached pagination equal to a fresh fold", async () => {
    const store = agentStore(opened, agent.id).sessions;
    const sessionId = await store.createSession();
    const history = (
      sessionId: string,
      limit: number,
      beforeId?: number,
    ): ReturnType<OpenedProject["handle"]["sessions"]["getRecentSessionHistory"]> =>
      opened.handle.sessions.getRecentSessionHistory(agent.id, sessionId, limit, beforeId);
    await seedEvents(store, sessionId, [userEvent("q0"), assistantEvent("a0")]);
    expect((await history(sessionId, 10)).entries).toHaveLength(2);

    const tail = Array.from({ length: 38 }, (_, i) => (i % 2 === 0 ? userEvent(`q${i}`) : assistantEvent(`a${i}`)));
    await store.appendEvents(
      sessionId,
      tail.map(
        (event, index) => ({ ...event, seq: index + 2, time: index + 3 }),
      ),
      1,
    );
    const after = await history(sessionId, 10);
    expect(after.entries).toHaveLength(10);
    expect(after.hasMore).toBe(true);

    const seen: number[] = [];
    let cursor: number | undefined;
    for (;;) {
      const page = await history(sessionId, 3, cursor);
      seen.push(...page.entries.map((e) => e.id));
      if (!page.hasMore || page.oldestId === null) break;
      cursor = page.oldestId;
    }
    const pages: number[][] = [];
    for (let start = 37; start >= 1; start -= 3) pages.push([start, start + 1, start + 2]);
    pages.push([0]);
    expect(seen).toEqual(pages.flat());
    expect([...seen].sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => i));
  });

  it("evicts least-recently-used sessions beyond the cache limit without changing results", async () => {
    const store = agentStore(opened, agent.id).sessions;
    const history = (
      sessionId: string,
      limit: number,
      beforeId?: number,
    ): ReturnType<OpenedProject["handle"]["sessions"]["getRecentSessionHistory"]> =>
      opened.handle.sessions.getRecentSessionHistory(agent.id, sessionId, limit, beforeId);
    const sessionIds: string[] = [];
    for (let i = 0; i < 34; i++) {
      const sessionId = await store.createSession();
      await seedEvents(store, sessionId, [userEvent(`q${i}`)]);
      sessionIds.push(sessionId);
      await history(sessionId, 10);
    }

    expect((await history(sessionIds[0], 10)).entries).toHaveLength(1);
    expect((await history(sessionIds[33], 10)).entries).toHaveLength(1);
  });
});

describe("SessionsService — delete", () => {
  let opened: OpenedProject | undefined;
  let stubs: ModelStubs | undefined;
  let agentId: string;

  const boot = async (entries?: LogEntry[]): Promise<void> => {
    opened = await openTempProject({
      existing: true,
      runConfig: { defaultModel: "openai/gpt-4o" },
      logger: entries ? createRecordingLogger(entries) : undefined,
    });
    stubs = stubModels(opened);
    agentId = (await createTestAgent(opened)).id;
    stubs.scripted([assistantMessage("a1")]);
  };

  afterEach(async () => {
    stubs?.restore();
    if (opened) await closeProject(opened);
    opened = undefined;
    stubs = undefined;
  });

  const sessions = () => opened!.handle.sessions;

  it("is a silent no-op for an agent the project does not know", async () => {
    await boot();
    const destroy = vi.spyOn(rawService(sessions()), "destroySession");

    await sessions().delete("nobody", "s1");

    expect(destroy).not.toHaveBeenCalled();
    expect(await sessions().listSessions("nobody")).toEqual([]);
  });

  it("archives the session record immediately", async () => {
    await boot();
    const sessionId = await sessions().createSession(agentId);
    expect((await sessions().getSession(agentId, sessionId))?.status).toBe("active");

    await sessions().delete(agentId, sessionId);

    expect((await sessions().getSession(agentId, sessionId))?.status).toBe("archived");
    expect(sessions().hasActiveSession(sessionId)).toBe(false);
    expect(() => sessions().getTurnContext(sessionId)).toThrow(/No active session/);
    await expect(sessions().restoreSession(agentId, sessionId)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("returns without waiting for the session to drain", async () => {
    await boot();
    const sessionId = await sessions().createSession(agentId);
    const closed: string[] = [];
    opened!.handle.ctx.on("session/closed", (scope) => closed.push(scope.sessionId));
    const service = rawService(sessions());
    const realDestroy = service.destroySession.bind(service);
    let release!: () => void;
    const drain = new Promise<void>((resolve) => {
      release = resolve;
    });
    const draining: string[] = [];
    vi.spyOn(service, "destroySession").mockImplementation((id) => {
      draining.push(id);
      return drain.then(() => realDestroy(id));
    });

    await sessions().delete(agentId, sessionId);

    expect(draining).toEqual([sessionId]);
    expect(closed).toEqual([]);
    expect((await sessions().getSession(agentId, sessionId))?.status).toBe("archived");

    release();
    await vi.waitFor(() => expect(closed).toEqual([sessionId]));
    expect(sessions().hasActiveSession(sessionId)).toBe(false);
  });

  it("logs a drain failure as error and keeps the archived record", async () => {
    const entries: LogEntry[] = [];
    await boot(entries);
    const sessionId = await sessions().createSession(agentId);
    vi.spyOn(rawService(sessions()), "destroySession").mockRejectedValue(new Error("drain boom"));

    await sessions().delete(agentId, sessionId);

    expect((await sessions().getSession(agentId, sessionId))?.status).toBe("archived");
    await vi.waitFor(() =>
      expect(entries.some((entry) => entry.level === "error" && entry.text.includes("drain boom"))).toBe(true),
    );
    expect(entries.some((entry) => entry.level === "warn" && entry.text.includes("drain boom"))).toBe(false);
  });

  it("refuses to delete an active session that belongs to another agent", async () => {
    await boot();
    const otherAgentId = (await createTestAgent(opened!, OTHER_PROFILE)).id;
    const sessionId = await sessions().createSession(agentId);
    const otherSessions = agentStore(opened!, otherAgentId).sessions;
    const destroy = vi.spyOn(rawService(sessions()), "destroySession");

    await expect(sessions().delete(otherAgentId, sessionId)).rejects.toThrow(NotFoundError);

    expect(destroy).not.toHaveBeenCalled();
    expect(sessions().hasActiveSession(sessionId)).toBe(true);
    expect((await sessions().getSession(agentId, sessionId))?.status).toBe("active");
    expect(await otherSessions.listSessions()).toEqual([]);
  });

  it("refuses to delete a session that another agent is restoring", async () => {
    await boot();
    const otherAgentId = (await createTestAgent(opened!, OTHER_PROFILE)).id;
    const sessionId = await agentStore(opened!, agentId).sessions.createSession();
    const readIndex = vi.spyOn(rawService(opened!.handle.project), "readIndex");
    let release!: () => void;
    const holding = new Promise<void>((resolve) => {
      release = resolve;
    });
    readIndex.mockImplementation(async () => {
      await holding;
      return "";
    });
    const pending = sessions().restoreSession(agentId, sessionId);
    await vi.waitFor(() => expect(readIndex).toHaveBeenCalledTimes(1));

    await expect(sessions().delete(otherAgentId, sessionId)).rejects.toThrow(NotFoundError);

    release();
    await expect(pending).resolves.toBe(sessionId);
    expect(sessions().hasActiveSession(sessionId)).toBe(true);
    expect((await sessions().getSession(agentId, sessionId))?.status).toBe("active");
  });

  it("still archives a cold session of the given agent and stays silent for an unknown session id", async () => {
    await boot();
    const coldId = await agentStore(opened!, agentId).sessions.createSession();

    await sessions().delete(agentId, coldId);
    await expect(sessions().delete(agentId, "missing")).resolves.toBeUndefined();

    expect((await sessions().getSession(agentId, coldId))?.status).toBe("archived");
  });
});
