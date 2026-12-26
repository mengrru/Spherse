import { afterEach, describe, expect, it, vi } from "vitest";
import { attachProjectRpc, closeProject, defineProjectGroup, type RpcHandlerEntry } from "../registry/index.js";
import { ChatSessionHub } from "../chat/chat-session-hub.js";
import { RuntimeClosedError } from "../chat/chat-errors.js";
import {
  TEST_AGENT_PROFILE,
  closeRealProject,
  openRealProject,
  scriptedReply,
  silentLogger,
  type RealProject,
} from "./registry-test-support.js";

const conn = { chatAttachment: () => undefined };

const sender = defineProjectGroup({
  name: "rpc-sessions",
  inject: ["sessions"],
  methods: {
    "sessions.sendMessage": (_ctx, config) => async (params) => {
      await config.chat.startDetachedRun(params.agentId, params.sessionId, params.content);
      return { ok: true };
    },
  },
});

describe("hub identity contract: config.chat and connection sub share handle.sessions", () => {
  const projects: RealProject[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const project of projects.splice(0)) await closeRealProject(project);
  });

  it("a run started through config.chat reaches a subscriber attached with handle.sessions", async () => {
    const project = await openRealProject({ scripted: true });
    projects.push(project);
    const { handle } = project;
    const hub = new ChatSessionHub(silentLogger);
    const rpc = await attachProjectRpc(handle, { chatHub: hub, groups: [sender] });
    const agent = await handle.agents.create("sender", TEST_AGENT_PROFILE);
    const sessionId = await handle.sessions.createSession(agent.id);
    const entry = rpc.methods.get("sessions.sendMessage");
    if (!entry) throw new Error("sessions.sendMessage missing");

    const events: Array<Record<string, unknown>> = [];
    const attachment = hub.attach(handle.sessions, agent.id, sessionId, (event) => {
      events.push(event as Record<string, unknown>);
    });
    await attachment.ready;
    expect(events[0]).toMatchObject({ type: "session_ready" });
    events.length = 0;

    const start = vi.spyOn(hub, "startDetachedRun");
    scriptedReply(project, "hello from the stub");
    expect(
      await entry.handler({ projectId: handle.project.projectId, agentId: agent.id, sessionId, content: "hi" }, conn),
    ).toEqual({ ok: true });

    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0][0]).toBe(handle.sessions);
    const sessionEvents = () =>
      events
        .filter((event) => event.type === "session_event")
        .map((event) => event.event as Record<string, unknown>);
    await vi.waitFor(() =>
      expect(sessionEvents().some((event) => event.type === "turn/end")).toBe(true),
    );
    expect(sessionEvents().map((event) => event.type)).toEqual(
      expect.arrayContaining(["user/message", "assistant/message", "turn/end"]),
    );
    expect(sessionEvents().find((event) => event.type === "user/message")).toMatchObject({
      data: { message: { role: "user" } },
    });
  });

  it("after closeProject both the group's chat starter and a new subscription get RuntimeClosedError", async () => {
    const project = await openRealProject({ scripted: true });
    projects.push(project);
    const { handle } = project;
    const hub = new ChatSessionHub(silentLogger);
    const rpc = await attachProjectRpc(handle, { chatHub: hub, groups: [sender] });
    const agent = await handle.agents.create("sender", TEST_AGENT_PROFILE);
    const sessionId = await handle.sessions.createSession(agent.id);
    const entry = rpc.methods.get("sessions.sendMessage");
    if (!entry) throw new Error("sessions.sendMessage missing");
    const attachment = hub.attach(handle.sessions, agent.id, sessionId, () => {});
    await attachment.ready;
    const captured: RpcHandlerEntry = entry;
    const projectId = handle.project.projectId;

    await closeProject(handle, hub);

    expect(rpc.methods.has("sessions.sendMessage")).toBe(false);
    await expect(
      captured.handler({ projectId, agentId: agent.id, sessionId, content: "late" }, conn),
    ).rejects.toBeInstanceOf(RuntimeClosedError);
    expect(() => hub.attach(handle.sessions, agent.id, sessionId, () => {})).toThrow(RuntimeClosedError);
  });
});
