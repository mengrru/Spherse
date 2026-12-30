import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorEventCode } from "@spherse/contracts";
import type { SessionEvent } from "@spherse/core";
import { ChatSessionHub } from "../../../chat/chat-session-hub.js";
import { RuntimeClosedError } from "../../../chat/chat-errors.js";
import { classifyRunError } from "../../../chat/classify-run-error.js";
import { sessionsGroup } from "../../../methods/sessions-group.js";
import { closeProject } from "../../../registry/index.js";
import { mountGroup } from "../../../testing.js";
import { scriptedReply, silentLogger } from "../../registry-test-support.js";
import {
  conn,
  createAgent,
  createSession,
  dataOf,
  projectPool,
  type GroupedProject,
} from "./support.js";

const SESSION_METHODS = [
  "sessions.listProject",
  "sessions.search",
  "sessions.listByAgent",
  "sessions.get",
  "sessions.create",
  "sessions.messages",
  "sessions.messagesPage",
  "sessions.rename",
  "sessions.delete",
  "sessions.status",
  "sessions.sendMessage",
];

function seededConversation(userText: string): { now: number; events: SessionEvent[]; messages: unknown[] } {
  const now = Date.now();
  const user = { role: "user", content: userText, timestamp: now };
  const assistant = {
    role: "assistant",
    content: [{ type: "text", text: "hello" }],
    usage: { input: 100, output: 40, cacheRead: 300, cacheWrite: 50, totalTokens: 490 },
    timestamp: now,
  };
  const events: SessionEvent[] = [
    { type: "user/message", seq: 0, time: now, data: { message: user as never } },
    { type: "assistant/message", seq: 1, time: now, data: { message: assistant as never } },
  ];
  return { now, events, messages: [user, assistant] };
}

async function seedPersistedConversation(project: GroupedProject) {
  const agent = await createAgent(project);
  const sessionId = await createSession(project, agent.id, "Needle session");
  const conversation = seededConversation("find the needle here");
  const store = project.handle.agents.get(agent.id);
  if (!store) throw new Error("agent store missing after create");
  await store.sessions.appendEvents(sessionId, conversation.events, 1);
  await project.handle.sessions.destroySession(sessionId);
  return { agentId: agent.id, sessionId, ...conversation };
}

describe("rpc-sessions on a real core project", () => {
  const pool = projectPool();

  afterEach(async () => {
    vi.restoreAllMocks();
    await pool.closeAll();
  });

  it("registers exactly the eleven session methods in declaration order", async () => {
    const project = await pool.open({ groups: [sessionsGroup] });

    expect([...project.rpc.methods.keys()]).toEqual(SESSION_METHODS);
    expect(sessionsGroup).toMatchObject({ name: "rpc-sessions", inject: ["sessions"], optional: false });
  });

  it("sessions.create opens a session on the real service and the read methods see it", async () => {
    const project = await pool.open({ groups: [sessionsGroup] });
    const agent = await createAgent(project);

    const created = await project.call("sessions.create", { agentId: agent.id, title: "Trip Plan" });
    const sessionId = dataOf<{ sessionId: string }>(created).sessionId;
    const stored = await project.handle.sessions.getSession(agent.id, sessionId);

    expect(stored).toMatchObject({ id: sessionId, agentId: agent.id, title: "Trip Plan", status: "active" });
    expect(project.handle.sessions.hasActiveSession(sessionId)).toBe(true);
    expect(dataOf(await project.call("sessions.get", { agentId: agent.id, sessionId }))).toEqual(stored);
    expect(dataOf(await project.call("sessions.listByAgent", { agentId: agent.id }))).toEqual([stored]);
    expect(dataOf(await project.call("sessions.listByAgent", { agentId: agent.id, limit: 1, offset: 0 }))).toEqual({
      items: [stored],
      hasMore: false,
    });
    expect(dataOf(await project.call("sessions.listProject", { perPage: 3 }))).toEqual({
      ok: true,
      sessions: [stored],
      byAgent: { [agent.id]: { hasMore: false, loaded: 1 } },
    });
    expect(dataOf(await project.call("sessions.listProject"))).toMatchObject({ sessions: [stored] });
  });

  it("sessions.create for an unknown agent maps the service NotFoundError to 100", async () => {
    const project = await pool.open({ groups: [sessionsGroup] });

    expect(await project.call("sessions.create", { agentId: "nobody" })).toMatchObject({
      ok: false,
      error: { code: 100, message: 'Agent profile "nobody" not found' },
    });
  });

  it("rejects out-of-range params with -32602 before touching the service", async () => {
    const project = await pool.open({ groups: [sessionsGroup] });
    const agent = await createAgent(project);

    for (const [method, params] of [
      ["sessions.listProject", { perPage: 0 }],
      ["sessions.listProject", { perPage: 101 }],
      ["sessions.search", { q: "a", limit: 500 }],
      ["sessions.create", { agentId: agent.id, title: "" }],
      ["sessions.sendMessage", { agentId: agent.id, sessionId: "s", content: "" }],
    ] as const) {
      expect(await project.call(method, params)).toMatchObject({
        ok: false,
        error: { code: -32602, message: `Invalid params for ${method}` },
      });
    }
    expect(await project.handle.sessions.listSessions(agent.id)).toEqual([]);
  });

  it("sessions.rename trims the title on the real store and surfaces blank titles as -32602", async () => {
    const project = await pool.open({ groups: [sessionsGroup] });
    const agent = await createAgent(project);
    const sessionId = await createSession(project, agent.id);

    expect(dataOf(await project.call("sessions.rename", { agentId: agent.id, sessionId, title: "  Renamed  " }))).toEqual(
      expect.objectContaining({ id: sessionId, title: "Renamed" }),
    );
    expect((await project.handle.sessions.getSession(agent.id, sessionId))?.title).toBe("Renamed");

    expect(await project.call("sessions.rename", { agentId: agent.id, sessionId, title: "   " })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "title is required" },
    });
    expect(await project.call("sessions.rename", { agentId: agent.id, sessionId: "missing", title: "x" })).toMatchObject({
      ok: false,
      error: { code: 100, message: 'Session "missing" not found' },
    });
  });

  it("sessions.delete archives the session through SessionsService.delete", async () => {
    const project = await pool.open({ groups: [sessionsGroup] });
    const agent = await createAgent(project);
    const sessionId = await createSession(project, agent.id);
    expect(project.handle.sessions.hasActiveSession(sessionId)).toBe(true);

    expect(await project.call("sessions.delete", { agentId: agent.id, sessionId })).toMatchObject({
      ok: true,
      data: { ok: true },
    });

    expect(await project.handle.sessions.getSession(agent.id, sessionId)).toMatchObject({ status: "archived" });
    expect(project.handle.sessions.hasActiveSession(sessionId)).toBe(false);
    expect(await project.call("sessions.delete", { agentId: agent.id, sessionId })).toMatchObject({ ok: true });
  });

  it("sessions.delete refuses another agent's session with 100 and leaves it active", async () => {
    const project = await pool.open({ groups: [sessionsGroup] });
    const owner = await createAgent(project);
    const other = await createAgent(project);
    const sessionId = await createSession(project, owner.id);

    expect(await project.call("sessions.delete", { agentId: other.id, sessionId })).toMatchObject({
      ok: false,
      error: { code: 100, message: `Session "${sessionId}" is not available` },
    });

    expect(project.handle.sessions.hasActiveSession(sessionId)).toBe(true);
    expect(await project.handle.sessions.getSession(owner.id, sessionId)).toMatchObject({ status: "active" });
    expect(await project.call("sessions.listByAgent", { agentId: other.id })).toMatchObject({ ok: true, data: [] });
  });

  it("sessions.get maps an unknown session to 100", async () => {
    const project = await pool.open({ groups: [sessionsGroup] });
    const agent = await createAgent(project);

    expect(await project.call("sessions.get", { agentId: agent.id, sessionId: "missing" })).toMatchObject({
      ok: false,
      error: { code: 100, message: "Session not found" },
    });
  });

  it("derives status, history and search from events persisted in the real store", async () => {
    const project = await pool.open({ groups: [sessionsGroup] });
    const { agentId, sessionId, now, messages } = await seedPersistedConversation(project);
    const ref = { agentId, sessionId };

    expect(dataOf(await project.call("sessions.status", ref))).toEqual({
      currentTokens: 490,
      contextWindowLimit: null,
      cacheHitRate: 0.75,
      turnInputTokens: 100,
      turnCacheReadTokens: 300,
      turnCacheWriteTokens: 50,
      turnOutputTokens: 40,
      userMessageCount: 1,
      messageCount: 2,
      running: false,
    });
    expect(dataOf(await project.call("sessions.messages", ref))).toEqual(messages);

    type Page = { entries: Array<{ id: number; message: unknown }>; hasMore: boolean; oldestId: number | null };
    const page = dataOf<Page>(await project.call("sessions.messagesPage", ref));
    expect(page.entries.map((entry) => entry.id)).toEqual([0, 1]);
    expect(page.entries.map((entry) => entry.message)).toEqual(messages);
    expect([page.hasMore, page.oldestId]).toEqual([false, 0]);

    const tail = dataOf<Page>(await project.call("sessions.messagesPage", { ...ref, limit: 1 }));
    expect(tail).toMatchObject({ hasMore: true, oldestId: 1 });
    expect(tail.entries.map((entry) => entry.id)).toEqual([1]);
    expect(tail.entries.map((entry) => entry.message)).toEqual([messages[1]]);
    expect(dataOf<Page>(await project.call("sessions.messagesPage", { ...ref, before: 1 }))).toEqual({
      entries: [{ id: 0, message: messages[0] }],
      hasMore: false,
      oldestId: 0,
    });

    expect(dataOf<{ results: unknown[] }>(await project.call("sessions.search", { q: "  needle  " })).results).toEqual([
      expect.objectContaining({
        agentId,
        sessionId,
        sessionTitle: "Needle session",
        seq: 0,
        role: "user",
        snippet: "find the needle here",
        time: now,
      }),
    ]);
    expect(dataOf(await project.call("sessions.search", { q: "   " }))).toEqual({ results: [] });
    expect(dataOf<{ results: unknown[] }>(await project.call("sessions.search", { q: "not in the log" })).results).toEqual(
      [],
    );
  });

  it("sessions.sendMessage starts the run on the same channel a connection subscriber uses", async () => {
    const hub = new ChatSessionHub(silentLogger);
    const project = await pool.open({ groups: [sessionsGroup], chatHub: hub, scripted: true });
    const agent = await createAgent(project);
    const sessionId = await createSession(project, agent.id);
    const events: Array<Record<string, unknown>> = [];
    let statusDuringRun: Promise<unknown> | null = null;
    const attachment = hub.attach(project.handle.sessions, agent.id, sessionId, (event) => {
      const rec = event as Record<string, unknown>;
      events.push(rec);
      if (
        !statusDuringRun &&
        rec.type === "session_event" &&
        (rec.event as { type?: unknown } | undefined)?.type === "user/message"
      ) {
        statusDuringRun = project.call("sessions.status", { agentId: agent.id, sessionId });
      }
    });
    await attachment.ready;
    events.length = 0;
    const start = vi.spyOn(hub, "startDetachedRun");
    scriptedReply(project, "hello from the scripted model");

    expect(await project.call("sessions.sendMessage", { agentId: agent.id, sessionId, content: "hi" })).toMatchObject({
      ok: true,
      data: { ok: true },
    });

    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]).toEqual([project.handle.sessions, agent.id, sessionId, "hi"]);
    const sessionEvents = () =>
      events
        .filter((event) => event.type === "session_event")
        .map((event) => event.event as Record<string, unknown>);
    await vi.waitFor(() =>
      expect(sessionEvents().some((event) => event.type === "turn/end")).toBe(true),
    );
    expect(statusDuringRun).not.toBeNull();
    expect(dataOf(await statusDuringRun! as never)).toMatchObject({ running: true });
    expect(dataOf(await project.call("sessions.status", { agentId: agent.id, sessionId }))).toMatchObject({
      running: false,
    });
    expect(sessionEvents().map((event) => event.type)).toEqual(
      expect.arrayContaining(["user/message", "assistant/message", "turn/end"]),
    );
    expect(sessionEvents().find((event) => event.type === "user/message")).toMatchObject({
      data: { message: { role: "user" } },
    });

    attachment.close();
  });

  it("surfaces a closed hub runtime as app error 100 without starting a run", async () => {
    const hub = new ChatSessionHub(silentLogger);
    const project = await pool.open({ groups: [sessionsGroup], chatHub: hub });
    const agent = await createAgent(project);
    const sessionId = await createSession(project, agent.id);
    hub.closeRuntime(project.handle.sessions);

    expect(await project.call("sessions.sendMessage", { agentId: agent.id, sessionId, content: "hi" })).toMatchObject({
      ok: false,
      error: { code: 100, message: "Project runtime is not available" },
    });
  });

  it("after closeProject the group's sendMessage entry and a new subscription both get RuntimeClosedError", async () => {
    const hub = new ChatSessionHub(silentLogger);
    const project = await pool.open({ groups: [sessionsGroup], chatHub: hub });
    const agent = await createAgent(project);
    const sessionId = await createSession(project, agent.id);
    const entry = project.rpc.methods.get("sessions.sendMessage");
    if (!entry) throw new Error("sessions.sendMessage missing");
    const attachment = hub.attach(project.handle.sessions, agent.id, sessionId, () => {});
    await attachment.ready;

    await closeProject(project.handle, hub);

    expect(project.rpc.methods.size).toBe(0);
    await expect(
      entry.handler({ projectId: project.projectId, agentId: agent.id, sessionId, content: "late" }, conn),
    ).rejects.toBeInstanceOf(RuntimeClosedError);
    expect(() => hub.attach(project.handle.sessions, agent.id, sessionId, () => {})).toThrow(RuntimeClosedError);
  });

  it("classifies real SessionsService errors for deleted sessions as SessionNotFound", async () => {
    const hub = new ChatSessionHub(silentLogger);
    const project = await pool.open({ groups: [sessionsGroup], chatHub: hub });
    const agent = await createAgent(project);
    const sessionId = await createSession(project, agent.id);
    await project.call("sessions.delete", { agentId: agent.id, sessionId });

    const attachment = hub.attach(project.handle.sessions, agent.id, sessionId, () => {});
    let readyErr: unknown;
    try {
      await attachment.ready;
    } catch (err) {
      readyErr = err;
    } finally {
      attachment.close();
    }
    expect(readyErr).toBeDefined();
    expect(classifyRunError(readyErr)).toBe(ErrorEventCode.SessionNotFound);
  });
});

describe("rpc-sessions handler wiring", () => {
  it("sessions.delete calls SessionsService.delete(agentId, sessionId) and answers ok", async () => {
    const sessions = { delete: vi.fn() };
    const mounted = await mountGroup(sessionsGroup, { services: { sessions } });
    const entry = mounted.methods.get("sessions.delete");
    if (!entry) throw new Error("sessions.delete missing");

    expect(await entry.handler({ projectId: "p1", agentId: "a1", sessionId: "s1" }, conn)).toEqual({ ok: true });
    expect(sessions.delete).toHaveBeenCalledExactlyOnceWith("a1", "s1");
    await mounted.dispose();
  });

  it("sessions.sendMessage goes through config.chat only and never touches the sessions service", async () => {
    const sessions = { sendMessage: vi.fn(), createSession: vi.fn(), restoreSession: vi.fn() };
    const startDetachedRun = vi.fn(async () => {});
    const mounted = await mountGroup(sessionsGroup, {
      services: { sessions },
      config: { chat: { startDetachedRun } },
    });
    const entry = mounted.methods.get("sessions.sendMessage");
    if (!entry) throw new Error("sessions.sendMessage missing");

    expect(await entry.handler({ projectId: "p1", agentId: "a1", sessionId: "s1", content: "hi" }, conn)).toEqual({
      ok: true,
    });
    expect(startDetachedRun).toHaveBeenCalledExactlyOnceWith("a1", "s1", "hi");
    expect(sessions.sendMessage).not.toHaveBeenCalled();
    expect(sessions.createSession).not.toHaveBeenCalled();
    expect(sessions.restoreSession).not.toHaveBeenCalled();
    await mounted.dispose();
  });
});
