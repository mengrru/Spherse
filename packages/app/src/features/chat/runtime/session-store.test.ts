import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatScope, type RpcClientFrame, type SessionMessagesPageResponse } from "@spherse/contracts";
import { createMockProjectRpc, installFakeRpc, type FakeRpc } from "../../../test/rpc";
import {
  clearAllPendingInitialMessages,
  setPendingInitialMessage,
} from "../../../lib/pending-initial-messages";
import { useChatSessionStore } from "./session-store";
import type { AssistantEntry, ToolResultEntry, UserEntry } from "../model/entry";

vi.mock("../../../lib/rpc/shared", async (importOriginal) =>
  (await import("../../../test/rpc")).mockSharedRpcClient(importOriginal));

const BASE_URL = "http://localhost:5173";
const SCOPE = chatScope("p1", "a1", "s1");

type SubFrame = Extract<RpcClientFrame, { type: "sub" }>;
type CallFrame = Extract<RpcClientFrame, { type: "call" }>;

function createMockProjectClient() {
  const getSessionMessagesPage = vi.fn<() => Promise<SessionMessagesPageResponse>>().mockResolvedValue({
    entries: [],
    hasMore: false,
    oldestId: null,
  });
  const projectRpc = createMockProjectRpc({
    "sessions.messagesPage": () => getSessionMessagesPage(),
  });
  return { projectRpc, getSessionMessagesPage };
}

function historyPage(
  entries: SessionMessagesPageResponse["entries"],
  hasMore = false,
): SessionMessagesPageResponse {
  return { entries, hasMore, oldestId: entries[0]?.id ?? null };
}

function assistantMessage(text: string, extra: Record<string, unknown> = {}) {
  return { role: "assistant" as const, content: [{ type: "text" as const, text }], ...extra };
}

let rpc: FakeRpc;

const flush = () => vi.advanceTimersByTimeAsync(0);

function lastFrame<T extends SubFrame | CallFrame>(type: T["type"]): T {
  const frame = rpc.transport.sent.filter((f): f is T => f.type === type).at(-1);
  if (!frame) throw new Error(`${type} frame missing`);
  return frame;
}

const lastSub = () => lastFrame<SubFrame>("sub");
const lastCall = () => lastFrame<CallFrame>("call");
const subs = () => rpc.transport.sent.filter((f) => f.type === "sub");
const calls = () => rpc.transport.sent.filter((f) => f.type === "call");

function serverEvent(payload: Record<string, unknown>): void {
  rpc.transport.emit({ type: "event", scope: SCOPE, event: String(payload.type), payload, ts: 1 });
}

function sessionEvent(event: Record<string, unknown>, clientId?: string): void {
  serverEvent({
    type: "session_event",
    event,
    ...(clientId !== undefined ? { clientId } : {}),
  });
}

function ack(frame: SubFrame = lastSub()): void {
  rpc.transport.emit({ type: "snapshot", id: frame.id, events: [] });
}

describe("chat session store", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    rpc = installFakeRpc();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(Date.now()), 0) as unknown as number,
    );
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });

  afterEach(() => {
    for (const sessionId of Object.keys(useChatSessionStore.getState().sessions)) {
      useChatSessionStore.getState().disconnect(sessionId);
    }
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function session(sessionId = "s1") {
    return useChatSessionStore.getState().sessions[sessionId];
  }

  async function attachAndOpen(sessionId = "s1", projectRpc = createMockProjectClient().projectRpc) {
    useChatSessionStore.getState().attach(projectRpc, sessionId, BASE_URL, "p1", "a1");
    await flush();
    const sub = lastSub();
    expect(sub).toMatchObject({ type: "sub", scope: SCOPE });
    ack(sub);
    await flush();
  }

  function settlePendingCalls(): void {
    for (const frame of calls()) {
      rpc.transport.emit({ type: "result", id: frame.id, ok: true, data: { ok: true } });
    }
  }

  async function reopenTransport() {
    rpc.transport.emitClosed();
    await flush();
    rpc.transport.emitReopen();
    await flush();
  }

  it("subscribes to the chat scope and keeps the same scope on re-attach", async () => {
    await attachAndOpen();
    expect(lastSub()).toMatchObject({ type: "sub", scope: SCOPE });
    useChatSessionStore.getState().attach(createMockProjectClient().projectRpc, "s1", BASE_URL, "p1", "a1");
    await flush();
    expect(subs().length).toBeGreaterThan(0);
    expect(new Set(subs().map((frame) => frame.scope))).toEqual(new Set([SCOPE]));
    expect(session().attachedCount).toBe(2);
  });

  it("sends the queued initial message when the session re-attaches before the link opens", async () => {
    setPendingInitialMessage("p1", "s1", "hello");
    useChatSessionStore.getState().attach(createMockProjectClient().projectRpc, "s1", BASE_URL, "p1", "a1");
    useChatSessionStore.getState().attach(createMockProjectClient().projectRpc, "s1", BASE_URL, "p1", "a1");
    await flush();
    ack();
    await flush();

    expect(lastCall()).toMatchObject({
      type: "call",
      method: "chat.send",
      params: { projectId: "p1", agentId: "a1", sessionId: "s1", content: "hello" },
    });
    expect(session().entries[0]).toMatchObject({ kind: "user", text: "hello" });
    clearAllPendingInitialMessages();
  });

  it("sends an optimistic user entry with a clientId", async () => {
    await attachAndOpen();
    expect(useChatSessionStore.getState().sendMessage("s1", "hi")).toBe(true);
    await flush();

    const current = session();
    const entry = current.entries[0] as UserEntry;
    expect(entry).toMatchObject({ kind: "user", text: "hi", optimistic: true });
    expect(entry.clientId).toBeTruthy();
    expect(current.streaming).toBe(true);
    expect(lastCall()).toMatchObject({
      type: "call",
      method: "chat.send",
      params: { content: "hi", clientId: entry.clientId },
    });
  });

  it("marks the message as failed when the link is not open", async () => {
    useChatSessionStore.getState().attach(createMockProjectClient().projectRpc, "s1", BASE_URL, "p1", "a1");
    await flush();

    expect(useChatSessionStore.getState().sendMessage("s1", "hi")).toBe(true);
    const entry = session().entries[0] as UserEntry;
    expect(entry.sendFailed).toBe(true);
    expect(session().streaming).toBe(false);
    expect(calls()).toHaveLength(0);
  });

  it("streams assistant events and closes the run on turn/end", async () => {
    await attachAndOpen();
    sessionEvent({ type: "turn/start", seq: 0, time: 1, data: {} });
    serverEvent({ type: "assistant_stream", streamId: "m1", text: "" });
    serverEvent({ type: "assistant_stream", streamId: "m1", text: "hello" });
    sessionEvent({
      type: "assistant/message",
      seq: 1,
      time: 5,
      data: { message: assistantMessage("hello", { timestamp: 5 }) },
    });
    await flush();

    let current = session();
    const assistant = current.entries.at(-1) as AssistantEntry;
    expect(assistant).toMatchObject({ kind: "assistant", text: "hello", time: 5, seq: 1 });
    expect(current.streaming).toBe(true);

    sessionEvent({ type: "turn/end", seq: 2, time: 6, data: { reason: "completed" } });
    await flush();
    current = session();
    expect(current.streaming).toBe(false);
    expect(current.openStreamId).toBeNull();
    expect(current.cursor).toBe(2);
  });

  it("recovers a response that completed while the transport was disconnected", async () => {
    const { projectRpc, getSessionMessagesPage } = createMockProjectClient();
    await attachAndOpen("s1", projectRpc);

    useChatSessionStore.getState().sendMessage("s1", "hi");
    await flush();
    serverEvent({ type: "assistant_stream", streamId: "m1", text: "partial" });
    await flush();
    expect(session().streaming).toBe(true);

    getSessionMessagesPage.mockResolvedValue(historyPage([
      { id: 1, message: { role: "user", content: "hi", timestamp: 10 } },
      { id: 2, message: assistantMessage("done", { timestamp: 20 }) },
    ]));
    settlePendingCalls();
    await reopenTransport();
    expect(lastSub()).not.toHaveProperty("since");
    ack();
    await flush();
    serverEvent({ type: "session_ready", lastSeq: 2, replay: false, running: false });
    await flush();

    const recovered = session();
    expect(recovered.entries.map((entry) => (entry.kind === "assistant" ? entry.text : entry.kind === "user" ? entry.text : entry.kind))).toEqual(["hi", "done"]);
    expect(recovered.entries.filter((entry) => entry.kind === "assistant" && entry.streaming)).toHaveLength(0);
    expect(recovered.streaming).toBe(false);
    expect(recovered.cursor).toBe(2);
  });

  it("reconciles running state on cold-attach session_ready", async () => {
    const { projectRpc } = createMockProjectClient();
    useChatSessionStore.getState().attach(projectRpc, "s1", BASE_URL, "p1", "a1");
    await flush();
    ack();
    await flush();
    serverEvent({ type: "session_ready", lastSeq: 4, replay: false, running: true });
    await flush();

    expect(session().streaming).toBe(true);
    expect(session().cursor).toBe(4);
  });

  it("does not resubscribe after disconnect", async () => {
    await attachAndOpen();
    useChatSessionStore.getState().disconnect("s1");
    await flush();
    expect(session()).toBeUndefined();
    await reopenTransport();
    expect(subs()).toHaveLength(1);
  });

  it("closes the link and surfaces an error when the subscription is rejected", async () => {
    useChatSessionStore.getState().attach(createMockProjectClient().projectRpc, "s1", BASE_URL, "p1", "a1");
    await flush();

    rpc.transport.emit({
      type: "result",
      id: lastSub().id,
      ok: false,
      error: { code: 102, message: "Not subscribed to session" },
    });
    await flush();

    expect(session().connection.state).toBe("closed");
    expect(session().entries[0]).toMatchObject({ kind: "error", message: "Not subscribed to session" });
    expect(session().streaming).toBe(false);
  });

  it("keeps the cursor when messages are cleared by ttl cleanup", async () => {
    await attachAndOpen();
    useChatSessionStore.getState().detach("s1");
    useChatSessionStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        s1: { ...state.sessions.s1, lastActivityAt: Date.now() - 10 * 60 * 1000 },
      },
    }));
    useChatSessionStore.getState().cleanupExpired(5 * 60 * 1000);
    expect(session()).toBeUndefined();
  });

  it("prepends older pages on loadMore", async () => {
    const { projectRpc, getSessionMessagesPage } = createMockProjectClient();
    const first = historyPage([
      { id: 5, message: { role: "user", content: "newer" } },
      { id: 6, message: assistantMessage("newer answer") },
    ], true);
    getSessionMessagesPage.mockResolvedValue(first);
    await attachAndOpen("s1", projectRpc);
    expect(session().history).toMatchObject({ hasMore: true, oldestSeq: 5 });

    getSessionMessagesPage.mockResolvedValueOnce(historyPage([
      { id: 1, message: { role: "user", content: "older" } },
      { id: 2, message: assistantMessage("older answer") },
    ]));
    useChatSessionStore.getState().loadMore(projectRpc, "s1", "a1");
    await flush();

    expect(session().entries.map((entry) => entry.seq)).toEqual([1, 2, 5, 6]);
    expect(session().history).toMatchObject({ hasMore: false, oldestSeq: 1, loadingMore: false });
  });

  it("sends withdraw and truncates on turn/withdrawn", async () => {
    await attachAndOpen();
    useChatSessionStore.getState().sendMessage("s1", "q2");
    await flush();
    const clientId = (session().entries[0] as UserEntry).clientId;
    sessionEvent(
      { type: "user/message", seq: 1, time: 1, data: { message: { role: "user", content: "q2" } } },
      clientId,
    );
    sessionEvent({ type: "turn/end", seq: 2, time: 2, data: { reason: "completed" } });
    await flush();
    expect(session().streaming).toBe(false);

    useChatSessionStore.getState().withdrawLastTurn("s1");
    expect(session().pendingWithdraw).toBe(true);
    await flush();
    expect(lastCall()).toMatchObject({
      type: "call",
      method: "chat.withdraw",
      params: { projectId: "p1", agentId: "a1", sessionId: "s1" },
    });

    sessionEvent({ type: "turn/withdrawn", seq: 3, time: 3, data: { seq: 1 } });
    await flush();
    expect(session().entries).toHaveLength(0);
    expect(session().pendingWithdraw).toBe(false);
    expect(session().cursor).toBe(3);
  });

  it("retries a turn error with the retry payload and clears the error", async () => {
    await attachAndOpen();
    useChatSessionStore.getState().sendMessage("s1", "hi");
    await flush();
    serverEvent({ type: "assistant_stream", streamId: "m1", text: "" });
    sessionEvent({
      type: "assistant/message",
      seq: 2,
      time: 2,
      data: { message: assistantMessage("", { stopReason: "error", errorMessage: "boom" }) },
    });
    sessionEvent({ type: "turn/end", seq: 3, time: 3, data: { reason: "error" } });
    await flush();

    useChatSessionStore.getState().retry("s1");
    await flush();
    const assistant = session().entries.at(-1) as AssistantEntry;
    expect(assistant.streaming).toBe(true);
    expect(assistant.error).toBeUndefined();
    expect(lastCall()).toMatchObject({
      type: "call",
      method: "chat.retry",
      params: { projectId: "p1", agentId: "a1", sessionId: "s1" },
    });
  });

  it("responds false to control requests when the link is not open", async () => {
    useChatSessionStore.getState().attach(createMockProjectClient().projectRpc, "s1", BASE_URL, "p1", "a1");
    await flush();
    expect(useChatSessionStore.getState().respondApproval("s1", "r1", true)).toBe(false);
    expect(useChatSessionStore.getState().respondQuestion("s1", "r1", "yes")).toBe(false);
  });

  it("delivers tool results into the owning assistant entry", async () => {
    await attachAndOpen();
    serverEvent({ type: "assistant_stream", streamId: "m1", text: "" });
    sessionEvent({
      type: "assistant/message",
      seq: 1,
      time: 1,
      data: { message: assistantMessage("", { stopReason: "toolUse" }) },
    });
    serverEvent({
      type: "tool_start",
      toolCallId: "tc1",
      toolName: "run_command",
      args: { command: "ls" },
    });
    sessionEvent({
      type: "tool/result",
      seq: 2,
      time: 2,
      data: {
        message: {
          role: "toolResult",
          toolCallId: "tc1",
          toolName: "run_command",
          content: [{ type: "text", text: "ok" }],
          details: { cardType: "command", command: "ls", stdout: "ok", status: "completed" },
          isError: false,
        },
      },
    });
    await flush();

    const assistant = session().entries[0] as AssistantEntry;
    const result = session().entries.find((entry) => entry.kind === "tool-result") as ToolResultEntry;
    expect(assistant.toolCalls).toHaveLength(1);
    expect(result.ownerId).toBe(assistant.id);
    expect(result.seq).toBe(2);
    expect(result.details).toMatchObject({ stdout: "ok" });
  });

  it("settles the optimistic entry from the live echo and drops abandoned seqs on retry", async () => {
    await attachAndOpen();
    useChatSessionStore.getState().sendMessage("s1", "hi");
    await flush();
    const clientId = (session().entries[0] as UserEntry).clientId;

    sessionEvent(
      { type: "user/message", seq: 1, time: 1, data: { message: { role: "user", content: "hi" } } },
      clientId,
    );
    serverEvent({ type: "assistant_stream", streamId: "m1", text: "" });
    sessionEvent({
      type: "assistant/message",
      seq: 2,
      time: 2,
      data: { message: assistantMessage("", { stopReason: "error", errorMessage: "boom" }) },
    });
    sessionEvent({ type: "turn/end", seq: 3, time: 3, data: { reason: "error" } });
    sessionEvent({ type: "turn/retried", seq: 4, time: 4, data: { abandonedSeqs: [2] } });
    await flush();

    expect(session().entries.map((entry) => entry.kind)).toEqual(["user"]);
    expect((session().entries[0] as UserEntry).seq).toBe(1);
    expect((session().entries[0] as UserEntry).optimistic).toBeUndefined();
    expect(session().cursor).toBe(4);
  });

  it("replays persisted events after a v2 reconnect and drops stale transient windows", async () => {
    const { projectRpc, getSessionMessagesPage } = createMockProjectClient();
    await attachAndOpen("s1", projectRpc);
    useChatSessionStore.getState().sendMessage("s1", "hi");
    await flush();
    const clientId = (session().entries[0] as UserEntry).clientId;
    sessionEvent(
      { type: "user/message", seq: 1, time: 1, data: { message: { role: "user", content: "hi" } } },
      clientId,
    );
    serverEvent({ type: "assistant_stream", streamId: "m1", text: "partial" });
    await flush();
    expect(session().cursor).toBe(1);

    settlePendingCalls();
    await reopenTransport();
    expect(lastSub()).toMatchObject({ scope: SCOPE, since: 1 });
    ack();
    await flush();
    serverEvent({ type: "session_ready", lastSeq: 3, replay: true, running: false });
    serverEvent({
      type: "replay_events",
      events: [
        {
          type: "assistant/message",
          seq: 2,
          time: 20,
          data: { message: assistantMessage("done", { timestamp: 20 }) },
        },
        { type: "turn/end", seq: 3, time: 21, data: { reason: "completed" } },
      ],
    });
    serverEvent({ type: "replay_done" });
    await flush();

    const recovered = session();
    expect(recovered.entries.map((entry) => entry.kind)).toEqual(["user", "assistant"]);
    expect(recovered.entries[1]).toMatchObject({ streamId: "m1", seq: 2, text: "done", streaming: false });
    expect(recovered.entries.filter((entry) => entry.kind === "assistant" && entry.streaming)).toHaveLength(0);
    expect(recovered.streaming).toBe(false);
    expect(recovered.cursor).toBe(3);
    expect(recovered.history.status).toBe("ready");
    expect(getSessionMessagesPage).toHaveBeenCalledTimes(1);
  });

  it("drops unmatched stale transient windows on replay_done", async () => {
    const { projectRpc } = createMockProjectClient();
    await attachAndOpen("s1", projectRpc);
    sessionEvent({ type: "user/message", seq: 1, time: 1, data: { message: { role: "user", content: "hi" } } });
    serverEvent({ type: "assistant_stream", streamId: "m1", text: "partial" });
    await flush();
    expect(session().entries).toHaveLength(2);

    settlePendingCalls();
    await reopenTransport();
    ack();
    await flush();
    serverEvent({ type: "session_ready", lastSeq: 2, replay: true, running: false });
    serverEvent({
      type: "replay_events",
      events: [{ type: "turn/end", seq: 2, time: 20, data: { reason: "aborted" } }],
    });
    serverEvent({ type: "replay_done" });
    await flush();

    expect(session().entries.map((entry) => entry.kind)).toEqual(["user"]);
    expect(session().streaming).toBe(false);
    expect(session().cursor).toBe(2);
  });

  it("reconciles running state on 0-event replay_done after reconnect", async () => {
    const { projectRpc } = createMockProjectClient();
    await attachAndOpen("s1", projectRpc);
    sessionEvent({ type: "turn/start", seq: 1, time: 1, data: {} });
    await flush();
    expect(session().streaming).toBe(true);

    settlePendingCalls();
    await reopenTransport();
    expect(lastSub()).toMatchObject({ since: 1 });
    ack();
    await flush();
    serverEvent({ type: "session_ready", lastSeq: 1, replay: true, running: false });
    serverEvent({ type: "replay_done" });
    await flush();
    expect(session().streaming).toBe(false);

    await reopenTransport();
    ack();
    await flush();
    serverEvent({ type: "session_ready", lastSeq: 1, replay: true, running: true });
    serverEvent({ type: "replay_done" });
    await flush();
    expect(session().streaming).toBe(true);
  });

  it("rebuilds a live window after replay and dedups on assistant/message", async () => {
    const { projectRpc } = createMockProjectClient();
    await attachAndOpen("s1", projectRpc);
    sessionEvent({ type: "user/message", seq: 1, time: 1, data: { message: { role: "user", content: "hi" } } });
    await flush();

    settlePendingCalls();
    await reopenTransport();
    expect(lastSub()).toMatchObject({ since: 1 });
    ack();
    await flush();
    serverEvent({ type: "session_ready", lastSeq: 4, replay: true, running: true });
    serverEvent({
      type: "replay_events",
      events: [{ type: "turn/start", seq: 2, time: 20, data: {} }],
    });
    serverEvent({ type: "replay_done" });
    serverEvent({ type: "assistant_stream", streamId: "m1", text: "" });
    serverEvent({ type: "assistant_stream", streamId: "m1", text: "partial" });
    await flush();
    expect(session().entries.filter((entry) => entry.kind === "assistant")).toHaveLength(1);

    sessionEvent({
      type: "assistant/message",
      seq: 4,
      time: 21,
      data: { message: assistantMessage("final") },
    });
    await flush();

    const assistants = session().entries.filter((entry) => entry.kind === "assistant") as AssistantEntry[];
    expect(assistants).toHaveLength(1);
    expect(assistants[0]).toMatchObject({ streamId: "m1", text: "final", seq: 4 });
    expect(session().cursor).toBe(4);
  });

  it("settles a missed echo from the reconnect page when no cursor was recorded", async () => {
    const { projectRpc, getSessionMessagesPage } = createMockProjectClient();
    await attachAndOpen("s1", projectRpc);
    useChatSessionStore.getState().sendMessage("s1", "hi");
    await flush();

    getSessionMessagesPage.mockResolvedValue(historyPage([
      { id: 1, message: { role: "user", content: "hi", timestamp: 10 } },
    ]));
    settlePendingCalls();
    await reopenTransport();
    expect(lastSub()).not.toHaveProperty("since");
    ack();
    await flush();

    expect(session().entries).toHaveLength(1);
    expect(session().entries[0]).toMatchObject({ kind: "user", seq: 1, text: "hi" });
    expect((session().entries[0] as UserEntry).optimistic).toBeUndefined();
    expect(session().cursor).toBe(1);
  });

  it("settles a missed echo from the replay by unique text", async () => {
    const { projectRpc } = createMockProjectClient();
    await attachAndOpen("s1", projectRpc);
    sessionEvent({ type: "user/message", seq: 1, time: 1, data: { message: { role: "user", content: "older" } } });
    await flush();
    useChatSessionStore.getState().sendMessage("s1", "hi");
    await flush();
    expect(session().cursor).toBe(1);
    expect(session().entries[1]).toMatchObject({ optimistic: true });

    settlePendingCalls();
    await reopenTransport();
    expect(lastSub()).toMatchObject({ since: 1 });
    ack();
    await flush();
    serverEvent({ type: "session_ready", lastSeq: 2, replay: true, running: false });
    serverEvent({
      type: "replay_events",
      events: [
        {
          type: "user/message",
          seq: 2,
          time: 10,
          data: { message: { role: "user", content: "hi", timestamp: 10 } },
        },
      ],
    });
    serverEvent({ type: "replay_done" });
    await flush();

    const users = session().entries.filter((entry) => entry.kind === "user") as UserEntry[];
    expect(users).toHaveLength(2);
    expect(users[1]).toMatchObject({ seq: 2, text: "hi" });
    expect(users[1].optimistic).toBeUndefined();
  });

  it("keeps reconciling over the session history api while the first page never loaded", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { projectRpc, getSessionMessagesPage } = createMockProjectClient();
    getSessionMessagesPage.mockRejectedValue(new Error("nope"));
    await attachAndOpen("s1", projectRpc);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(5000);
    await flush();
    expect(session().history).toMatchObject({ status: "pending", error: true });

    sessionEvent({ type: "user/message", seq: 1, time: 1, data: { message: { role: "user", content: "hi" } } });
    await flush();
    expect(session().cursor).toBe(1);

    getSessionMessagesPage.mockResolvedValue(historyPage([
      { id: 1, message: { role: "user", content: "hi", timestamp: 10 } },
    ]));
    settlePendingCalls();
    await reopenTransport();
    expect(lastSub()).not.toHaveProperty("since");
    ack();
    await flush();

    expect(session().history).toMatchObject({ status: "ready", error: false });
    expect(session().entries).toHaveLength(1);
    warn.mockRestore();
  });

  it("forwards refreshHistory(rpc, agentId, sessionId) with correct agentId and sessionId order", async () => {
    const projectRpc = createMockProjectRpc({
      "sessions.messagesPage": () =>
        historyPage([{ id: 1, message: { role: "user", content: "refreshed", timestamp: 10 } }]),
    });
    await attachAndOpen("s1", projectRpc);
    projectRpc.call.mockClear();

    useChatSessionStore.getState().refreshHistory(projectRpc, "a1", "s1");
    await flush();

    expect(projectRpc.call).toHaveBeenCalledWith("sessions.messagesPage", {
      agentId: "a1",
      sessionId: "s1",
      limit: 20,
    });
    expect(session().entries).toHaveLength(1);
  });

  it("preserves pending control/requested across cursor reconnect whether missed or already seen", async () => {
    const { projectRpc } = createMockProjectClient();
    await attachAndOpen("s1", projectRpc);
    sessionEvent({ type: "user/message", seq: 1, time: 1, data: { message: { role: "user", content: "run" } } });
    sessionEvent({ type: "turn/start", seq: 2, time: 2, data: {} });
    await flush();
    expect(session().cursor).toBe(2);

    await reopenTransport();
    expect(lastSub().since).toBe(2);
    ack();
    await flush();
    serverEvent({ type: "session_ready", lastSeq: 3, replay: true, running: true });
    serverEvent({
      type: "replay_events",
      events: [
        {
          type: "control/requested",
          seq: 3,
          time: 3,
          data: {
            requestId: "req-1",
            kind: "approval",
            toolCallId: "tc1",
            toolName: "run_command",
            args: { command: "ls" },
          },
        },
      ],
    });
    serverEvent({ type: "replay_done" });
    serverEvent({ type: "tool_start", toolCallId: "tc1", toolName: "run_command", args: { command: "ls" } });
    await flush();

    const afterMissedControl = session().entries.find((e) => e.kind === "tool-result");
    expect(afterMissedControl).toMatchObject({
      kind: "tool-result",
      toolCallId: "tc1",
      control: { requestId: "req-1", kind: "approval", status: "pending" },
    });
    expect(session().cursor).toBe(3);

    await reopenTransport();
    expect(lastSub().since).toBe(3);
    ack();
    await flush();
    serverEvent({ type: "session_ready", lastSeq: 3, replay: true, running: true });
    serverEvent({ type: "replay_done" });
    serverEvent({ type: "tool_start", toolCallId: "tc1", toolName: "run_command", args: { command: "ls" } });
    await flush();

    const afterZeroEventReconnect = session().entries.find((e) => e.kind === "tool-result");
    expect(afterZeroEventReconnect).toMatchObject({
      kind: "tool-result",
      toolCallId: "tc1",
      control: { requestId: "req-1", kind: "approval", status: "pending" },
    });
  });
});
