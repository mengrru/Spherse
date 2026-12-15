import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeProject, openTempProject, writeFile, type OpenedProject } from "../helpers.js";
import {
  TEST_AGENT_PROFILE,
  agentStore,
  assistantEvent,
  assistantMessage,
  createTestAgent,
  rawService,
  seedEvents,
  stubModels,
  userEvent,
  type ModelStubs,
} from "./sessions-helpers.js";

describe("SessionRunner — context engineering", () => {
  let opened: OpenedProject;
  let stubs: ModelStubs;
  let agentId: string;

  const toolCallAssistant = (calls: Array<{ id: string; name: string }>): ReturnType<typeof assistantEvent> => ({
    type: "assistant/message",
    data: {
      message: {
        role: "assistant",
        content: [...calls.map((call) => ({ type: "toolCall", ...call }))],
        stopReason: "toolUse",
        timestamp: 2,
      } as never,
    },
  });
  const toolResult = (toolCallId: string): ReturnType<typeof userEvent> => ({
    type: "tool/result",
    data: {
      message: {
        role: "toolResult",
        toolCallId,
        toolName: "read_file",
        content: [{ type: "text", text: "content" }],
        isError: false,
        timestamp: 3,
      },
    },
  });

  beforeEach(async () => {
    opened = await openTempProject({
      existing: true,
      runConfig: { defaultModel: "openai/gpt-4o" },
      plugins: [],
    });
    stubs = stubModels(opened);
    stubs.scripted([assistantMessage("ok")]);
    agentId = (await createTestAgent(opened)).id;
  });

  afterEach(async () => {
    stubs.restore();
    vi.restoreAllMocks();
    await closeProject(opened);
  });

  const sessions = () => opened.handle.sessions;
  const store = () => agentStore(opened, agentId).sessions;
  const promptOf = (sessionId: string) => sessions().getTurnContext(sessionId).systemPrompt;
  const rolesOf = (sessionId: string) =>
    sessions().getTurnContext(sessionId).messages.map((message) => (message as { role: string }).role);

  it("builds the system prompt with agent-profile only", async () => {
    const sessionId = await sessions().createSession(agentId);
    const prompt = promptOf(sessionId);

    expect(prompt).toContain("<agent-profile>");
    expect(prompt).toContain("Test agent for sessions.");
    expect(prompt).not.toContain("<project-instructions>");
    expect(prompt).not.toContain("## Available Skills");
  });

  it("includes project-instructions when AGENTS.md exists", async () => {
    await writeFile(opened.root, "AGENTS.md", "# Custom Project\n\nCustom instructions here.");
    const sessionId = await sessions().createSession(agentId);

    expect(promptOf(sessionId)).toContain("<project-instructions>");
    expect(promptOf(sessionId)).toContain("Custom Project");
  });

  it("includes session-context with name, slug and session id", async () => {
    const profile = opened.handle.agents.getProfile(agentId)!;
    const sessionId = await sessions().createSession(agentId);
    const prompt = promptOf(sessionId);

    expect(prompt).toContain("<session-context>");
    expect(prompt).toContain(`agent-name: ${profile.name}`);
    expect(prompt).toContain(`agent-slug: ${profile.slug}`);
    expect(prompt).toContain(`session-id: ${sessionId}`);
    expect(prompt).not.toContain("agent-alias:");
  });

  it("includes agent-alias in session-context when present", async () => {
    const aliased = await createTestAgent(opened, TEST_AGENT_PROFILE.replace("name: Test Agent", "name: Test Agent\nalias: 小明"));
    agentId = aliased.id;
    const sessionId = await sessions().createSession(agentId);

    expect(promptOf(sessionId)).toContain(`agent-name: ${aliased.name}`);
    expect(promptOf(sessionId)).toContain("agent-alias: 小明");
    expect(promptOf(sessionId)).toContain(`session-id: ${sessionId}`);
  });

  it("includes preloaded context files listed in the profile and skips missing or denied ones", async () => {
    await writeFile(opened.root, "world/magic.md", "Magic system content");
    await writeFile(opened.root, "secrets/key.md", "secret context");
    const contextual = await createTestAgent(
      opened,
      TEST_AGENT_PROFILE.replace("tools:\n  - read_file", "tools:\n  - read_file\ncontext:\n  - world/magic.md\n  - secrets/key.md\n  - nope.md"),
    );
    await opened.handle.project.updateAiAccessSettings(["secrets"]);
    agentId = contextual.id;
    const sessionId = await sessions().createSession(agentId);
    const prompt = promptOf(sessionId);

    expect(prompt).toContain('<context-file path="world/magic.md">\nMagic system content\n</context-file>');
    expect(prompt).not.toContain("secret context");
    expect(prompt).not.toContain("nope.md");
  });

  it("mounts no tools even though the profile whitelists some, because nothing contributes them yet", async () => {
    const sessionId = await sessions().createSession(agentId);
    const context = sessions().getTurnContext(sessionId);

    expect(opened.handle.agents.getProfile(agentId)?.tools).toEqual(["read_file"]);
    expect(context.tools).toEqual([]);
    expect(context.systemPrompt).not.toContain("read_file");
  });

  it("message log starts empty on create", async () => {
    const sessionId = await sessions().createSession(agentId);

    expect(await sessions().readSessionEventsAfter(agentId, sessionId, -1, 100)).toEqual([]);
    expect(await sessions().getSessionLastSeq(agentId, sessionId)).toBe(-1);
    expect(await store().readEvents(sessionId)).toEqual([]);
  });

  it("restore without restarts restores all message events", async () => {
    const sessionId = await store().createSession();
    await seedEvents(store(), sessionId, [
      { type: "turn/start", data: {} },
      userEvent("hello world"),
      assistantEvent("hi"),
      { type: "turn/end", data: { reason: "completed" } },
    ]);

    await sessions().restoreSession(agentId, sessionId);

    expect(rolesOf(sessionId)).toEqual(["system", "user", "assistant"]);
    const user = sessions().getTurnContext(sessionId).messages[1] as { content: { text: string }[] };
    expect(user.content[0].text).toBe("hello world");
    expect(await store().readEvents(sessionId)).toHaveLength(4);
  });

  it("restore synthesizes toolResult for interrupted tool calls, persists the repair and stays idempotent", async () => {
    const sessionId = await store().createSession();
    await seedEvents(store(), sessionId, [
      { type: "turn/start", data: {} },
      userEvent("run the tools"),
      toolCallAssistant([
        { id: "tc-1", name: "read_file" },
        { id: "tc-2", name: "read_file" },
      ]),
      toolResult("tc-1"),
    ]);

    const facts: string[] = [];
    opened.handle.ctx.on("session/event", (_scope, event) => facts.push(`${event.seq}:${event.type}`));
    await sessions().restoreSession(agentId, sessionId);

    const messages = sessions().getTurnContext(sessionId).messages as Array<{ role: string; toolCallId?: string; isError?: boolean; content: { text?: string }[] }>;
    const synthesized = messages.find((m) => m.role === "toolResult" && m.toolCallId === "tc-2");
    expect(synthesized).toMatchObject({ isError: true });
    expect(synthesized!.content[0].text).toContain("interrupted");
    const persisted = await store().readEvents(sessionId);
    expect(persisted.map((event) => event.type)).toEqual([
      "turn/start",
      "user/message",
      "assistant/message",
      "tool/result",
      "tool/result",
      "turn/end",
    ]);
    expect(persisted.at(-1)).toMatchObject({ type: "turn/end", data: { reason: "aborted" } });
    expect(facts).toEqual(["4:tool/result", "5:turn/end"]);

    await sessions().destroySession(sessionId);
    await sessions().restoreSession(agentId, sessionId);
    expect(await store().readEvents(sessionId)).toHaveLength(6);
    expect(
      (sessions().getTurnContext(sessionId).messages as Array<{ role: string; toolCallId?: string }>).filter(
        (m) => m.role === "toolResult" && m.toolCallId === "tc-2",
      ),
    ).toHaveLength(1);
  });

  it("restore leaves fully answered tool calls untouched", async () => {
    const sessionId = await store().createSession();
    await seedEvents(store(), sessionId, [
      { type: "turn/start", data: {} },
      userEvent("run the tool"),
      toolCallAssistant([{ id: "tc-1", name: "read_file" }]),
      toolResult("tc-1"),
      { type: "turn/end", data: { reason: "completed" } },
    ]);

    await sessions().restoreSession(agentId, sessionId);

    expect(rolesOf(sessionId)).toEqual(["system", "user", "assistant", "toolResult"]);
    expect(await store().readEvents(sessionId)).toHaveLength(5);
  });

  it("restore with compaction restart restores digest + tail", async () => {
    const sessionId = await store().createSession();
    await seedEvents(store(), sessionId, [
      userEvent("early q"),
      assistantEvent("early a"),
      { type: "compaction/applied", data: { anchorSeq: 1, digestContent: "[user]: early q", excludedSeqs: [] } },
      userEvent("tail question"),
      assistantEvent("tail answer"),
    ]);

    await sessions().restoreSession(agentId, sessionId);

    const context = sessions().getTurnContext(sessionId);
    expect((context.messages[0] as { role: string }).role).toBe("system");
    expect(context.messages).toHaveLength(4);
    expect(context.messages[1]).toMatchObject({ role: "user" });
    expect(JSON.stringify(context.messages[1])).toContain("<compaction-digest");
    expect(JSON.stringify(context.messages[1])).toContain("early q");
    expect(JSON.stringify(context.messages[2])).toContain("tail question");
    expect(context.messages[3]).toMatchObject({ role: "assistant" });
  });

  it("getTurnContext reports the session, a capture time and the empty tool list as plain data", async () => {
    const sessionId = await sessions().createSession(agentId);

    const context = sessions().getTurnContext(sessionId);

    expect(context.sessionId).toBe(sessionId);
    expect(Number.isNaN(Date.parse(context.capturedAt))).toBe(false);
    expect(Array.isArray(context.messages)).toBe(true);
    expect(context.tools).toEqual([]);
  });

  it("getTurnContext messages deep-equal what the LLM receives on a real turn (wire parity)", async () => {
    const stream = stubs.scripted([assistantMessage("wire ok")]);
    const sessionId = await sessions().createSession(agentId);

    await sessions().sendMessage(sessionId, "hello wire", [], () => {});

    expect(stream.calls()).toHaveLength(1);
    const wireMessages = stream.calls()[0].messages;
    const snapshot = sessions().getTurnContext(sessionId);
    expect(snapshot.messages).toEqual([...wireMessages, expect.objectContaining({ role: "assistant" })]);
    expect(wireMessages[0]).toMatchObject({ role: "system" });
    expect(wireMessages[1]).toMatchObject({ role: "user", content: [{ type: "text", text: "hello wire" }] });
  });

  it("sendMessage meta lands in the event log and never leaks to the LLM wire", async () => {
    const stream = stubs.scripted([assistantMessage("ok")]);
    const sessionId = await sessions().createSession(agentId);

    await sessions().sendMessage(sessionId, "from trigger", [], () => {}, { source: "triggered", triggerName: "daily" });
    await sessions().sendMessage(sessionId, "from user", [], () => {});

    const userEvents = (await sessions().readSessionEventsAfter(agentId, sessionId, -1, 100)).filter(
      (event) => event.type === "user/message",
    );
    expect(userEvents[0].data).toMatchObject({ source: "triggered", triggerName: "daily" });
    expect((userEvents[1].data as { source?: string }).source).toBeUndefined();
    expect((userEvents[1].data as { triggerName?: string }).triggerName).toBeUndefined();

    for (const call of stream.calls()) {
      for (const message of call.messages as Array<Record<string, unknown>>) {
        expect(message.source).toBeUndefined();
        expect(message.triggerName).toBeUndefined();
      }
    }
  });

  it("sendMessage with an attachment type nobody processes rejects before anything is persisted", async () => {
    const sessionId = await sessions().createSession(agentId);

    await expect(
      sessions().sendMessage(sessionId, "hi", [{ type: "pdf", path: "x", mimeType: "application/pdf" }], () => {}),
    ).rejects.toThrow(/Unsupported attachment type: pdf/);

    expect(await sessions().getSessionLastSeq(agentId, sessionId)).toBe(-1);
    await expect(sessions().sendMessage(sessionId, "still usable", [], () => {})).resolves.toBeUndefined();
  });
});

describe("SessionRunner — retry, withdraw and reload", () => {
  let opened: OpenedProject;
  let stubs: ModelStubs;
  let agentId: string;

  const failedTurn = [
    userEvent("hi"),
    assistantEvent("", { stopReason: "error", errorMessage: "boom" }),
  ];

  beforeEach(async () => {
    opened = await openTempProject({
      existing: true,
      runConfig: { defaultModel: "openai/gpt-4o" },
      plugins: [],
    });
    stubs = stubModels(opened);
    agentId = (await createTestAgent(opened)).id;
  });

  afterEach(async () => {
    stubs.restore();
    vi.restoreAllMocks();
    await closeProject(opened);
  });

  const sessions = () => opened.handle.sessions;
  const store = () => agentStore(opened, agentId).sessions;
  const promptOf = (sessionId: string) => sessions().getTurnContext(sessionId).systemPrompt;
  const typesOf = async (sessionId: string) => (await store().readEvents(sessionId)).map((event) => event.type);
  const roles = (sessionId: string): string[] =>
    sessions().getTurnContext(sessionId).messages.map((message) => (message as { role: string }).role);

  const restoreWith = async (events: Parameters<typeof seedEvents>[2]): Promise<string> => {
    const sessionId = await store().createSession();
    await seedEvents(store(), sessionId, events);
    await sessions().restoreSession(agentId, sessionId);
    return sessionId;
  };

  it("retryLastTurn abandons the failed assistant message (non-destructive) and runs the continuation", async () => {
    const stream = stubs.scripted([assistantMessage("recovered")]);
    const sessionId = await restoreWith(failedTurn);
    const deltas: string[] = [];

    await sessions().retryLastTurn(sessionId, (event) => deltas.push(event.type));

    expect(stream.calls()).toHaveLength(1);
    expect(stream.calls()[0].messages.map((message) => (message as { role: string }).role)).toEqual(["system", "user"]);
    expect(deltas).toEqual(["agent_start", "turn_start", "message_start", "message_end", "turn_end", "agent_end"]);
    expect(await typesOf(sessionId)).toEqual([
      "user/message",
      "assistant/message",
      "turn/retried",
      "turn/start",
      "assistant/message",
      "turn/end",
    ]);
    expect((await store().readEvents(sessionId))[2]).toMatchObject({ type: "turn/retried", data: { abandonedSeqs: [1] } });
    expect(await sessions().getSessionHistory(agentId, sessionId)).toEqual([
      expect.objectContaining({ role: "user", content: [{ type: "text", text: "hi" }] }),
      expect.objectContaining({ role: "assistant", content: [{ type: "text", text: "recovered" }] }),
    ]);
    expect(roles(sessionId)).toEqual(["system", "user", "assistant"]);
  });

  it("retryLastTurn rejects when the last assistant turn did not fail", async () => {
    const sessionId = await restoreWith([userEvent("hi"), assistantEvent("ok")]);

    await expect(sessions().retryLastTurn(sessionId, () => {})).rejects.toThrow(/no failed assistant turn/);
    expect(await typesOf(sessionId)).toEqual(["user/message", "assistant/message"]);
  });

  it("retryLastTurn rejects when the buffer no longer ends with the failed assistant message", async () => {
    const sessionId = await restoreWith([...failedTurn, userEvent("already answered")]);

    await expect(sessions().retryLastTurn(sessionId, () => {})).rejects.toThrow(/no failed assistant turn/);
  });

  it("retryLastTurn consumes a pending reload before continuing", async () => {
    stubs.scripted([assistantMessage("recovered")]);
    const sessionId = await restoreWith(failedTurn);
    await opened.handle.agents.update(agentId, TEST_AGENT_PROFILE.replace("Test agent for sessions.", "Reloaded prompt body."));

    await sessions().retryLastTurn(sessionId, () => {});

    expect(promptOf(sessionId)).toContain("Reloaded prompt body.");
    expect(promptOf(sessionId)).not.toContain("Test agent for sessions.");
  });

  it("withdrawLastTurn abandons the last user turn and syncs the agent buffer", async () => {
    const sessionId = await restoreWith([userEvent("q1"), assistantEvent("a1"), userEvent("q2"), assistantEvent("a2")]);

    await expect(sessions().withdrawLastTurn(sessionId)).resolves.toBe(2);

    expect((await store().readEvents(sessionId)).at(-1)).toMatchObject({ type: "turn/withdrawn", data: { seq: 2 } });
    expect(await sessions().getSessionHistory(agentId, sessionId)).toEqual([
      expect.objectContaining({ role: "user", content: [{ type: "text", text: "q1" }] }),
      expect.objectContaining({ role: "assistant" }),
    ]);
    expect(roles(sessionId)).toEqual(["system", "user", "assistant"]);
    expect(await store().readEvents(sessionId)).toHaveLength(5);
  });

  it("withdrawLastTurn restores an empty buffer when it withdraws the only turn", async () => {
    const sessionId = await restoreWith([userEvent("q1"), assistantEvent("a1")]);

    await expect(sessions().withdrawLastTurn(sessionId)).resolves.toBe(0);

    expect(roles(sessionId)).toEqual(["system"]);
    expect(await sessions().getSessionHistory(agentId, sessionId)).toEqual([]);
  });

  it("withdrawLastTurn rejects when the log has no user message", async () => {
    const sessionId = await store().createSession();
    await sessions().restoreSession(agentId, sessionId);

    await expect(sessions().withdrawLastTurn(sessionId)).rejects.toThrow(/no user message to withdraw/);
  });

  it("withdrawLastTurn rejects when the last user message is already withdrawn", async () => {
    const sessionId = await restoreWith([userEvent("q1"), assistantEvent("a1")]);
    await sessions().withdrawLastTurn(sessionId);

    await expect(sessions().withdrawLastTurn(sessionId)).rejects.toThrow(/no user message to withdraw/);
    expect((await store().readEvents(sessionId)).filter((event) => event.type === "turn/withdrawn")).toHaveLength(1);
  });

  it("withdrawLastTurn rejects when the last turn is already covered by a compaction digest", async () => {
    const sessionId = await restoreWith([
      userEvent("q1"),
      assistantEvent("a1"),
      { type: "compaction/applied", data: { anchorSeq: 1, digestContent: "digest of q1/a1", excludedSeqs: [] } },
      userEvent("q2"),
      assistantEvent("a2"),
      { type: "compaction/applied", data: { anchorSeq: 4, digestContent: "digest covering q2", excludedSeqs: [] } },
    ]);

    await expect(sessions().withdrawLastTurn(sessionId)).rejects.toThrow(/already compacted/);
    expect((await store().readEvents(sessionId)).filter((event) => event.type === "turn/withdrawn")).toHaveLength(0);
  });

  it("withdrawLastTurn succeeds when compaction only covers earlier turns", async () => {
    const sessionId = await restoreWith([
      userEvent("q1"),
      assistantEvent("a1"),
      { type: "compaction/applied", data: { anchorSeq: 1, digestContent: "digest of q1/a1", excludedSeqs: [] } },
      userEvent("q2"),
      assistantEvent("a2"),
    ]);

    await expect(sessions().withdrawLastTurn(sessionId)).resolves.toBe(3);

    expect(roles(sessionId)).toEqual(["system", "user"]);
    expect(JSON.stringify(sessions().getTurnContext(sessionId).messages[1])).toContain("digest of q1/a1");
  });

  it("a failing reload keeps the previous prompt and the turn still runs", async () => {
    stubs.scripted([assistantMessage("ok")]);
    const sessionId = await sessions().createSession(agentId);
    const before = promptOf(sessionId);
    await opened.handle.agents.update(agentId, TEST_AGENT_PROFILE.replace("Test agent for sessions.", "Reloaded prompt body."));
    vi.spyOn(rawService(opened.handle.project), "readIndex").mockRejectedValueOnce(new Error("EIO: read failed"));

    await expect(sessions().sendMessage(sessionId, "hi", [], () => {})).resolves.toBeUndefined();

    expect(promptOf(sessionId)).toBe(before);
    expect((await typesOf(sessionId)).at(-1)).toBe("turn/end");
  });

  it("a reload is skipped once the agent store is gone, without failing the turn", async () => {
    stubs.scripted([assistantMessage("ok")]);
    const sessionId = await sessions().createSession(agentId);
    const before = promptOf(sessionId);
    await opened.handle.agents.update(agentId, TEST_AGENT_PROFILE.replace("Test agent for sessions.", "Reloaded prompt body."));
    vi.spyOn(rawService(opened.handle.agents), "get").mockReturnValueOnce(undefined);

    await expect(sessions().sendMessage(sessionId, "hi", [], () => {})).resolves.toBeUndefined();

    expect(promptOf(sessionId)).toBe(before);
    expect((await typesOf(sessionId)).at(-1)).toBe("turn/end");
  });

  it("re-applying the run config after a reload follows the fresh profile", async () => {
    const stream = stubs.scripted([assistantMessage("ok")]);
    const sessionId = await sessions().createSession(agentId);
    sessions().setThinkingLevel("low");

    await opened.handle.agents.update(
      agentId,
      TEST_AGENT_PROFILE.replace("tools:\n  - read_file", "tools:\n  - read_file\nthinkingLevel: high\nmodel: custom/agent-own"),
    );
    await sessions().sendMessage(sessionId, "hi", [], () => {});

    expect(stream.calls().at(-1)).toMatchObject({ reasoning: "high", model: { id: "agent-own", provider: "custom" } });
  });

  it("rejects opening a session for an agent that does not exist", async () => {
    await expect(sessions().createSession("ghost")).rejects.toThrow('Agent profile "ghost" not found');
  });
});

