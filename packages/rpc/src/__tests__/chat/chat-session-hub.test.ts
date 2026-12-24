import { ConflictError } from "@spherse/core";
import { describe, expect, it, vi } from "vitest";
import { ChatSessionHub } from "../../chat/chat-session-hub.js";

function createRuntime() {
  let emit: ((event: any) => void) | undefined;
  let finish: (() => void) | undefined;
  let fail: ((err: Error) => void) | undefined;
  let logListener: ((event: any) => void) | undefined;
  let nextSeq = 0;
  const appendLog = (event: any) => logListener?.(event);
  const runtime = {
    restoreSession: vi.fn().mockResolvedValue(undefined),
    sendMessage: vi.fn(
      (_sessionId: string, _content: string, _attachments: unknown, onEvent: (event: any) => void) => {
        emit = onEvent;
        appendLog({ type: "turn/start", seq: nextSeq++, time: 1, data: {} });
        return new Promise<void>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        });
      },
    ),
    retryLastTurn: vi.fn(
      (_sessionId: string, onEvent: (event: any) => void) => {
        emit = onEvent;
        appendLog({ type: "turn/retried", seq: nextSeq++, time: 1, data: { abandonedSeqs: [] } });
        appendLog({ type: "turn/start", seq: nextSeq++, time: 1, data: {} });
        return new Promise<void>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        });
      },
    ),
    withdrawLastTurn: vi.fn(() => {
      appendLog({ type: "turn/withdrawn", seq: nextSeq++, time: 1, data: { seq: 4 } });
      return Promise.resolve(4);
    }),
    abortSession: vi.fn(),
    resolveControlRequest: vi.fn().mockResolvedValue(undefined),
    releaseSession: vi.fn(() => true),
    subscribeSessionEvents: vi.fn(
      (_sessionId: string, listener: (event: any) => void) => {
        logListener = listener;
        return () => {
          logListener = undefined;
        };
      },
    ),
    getActiveSessionEvents: vi.fn((): any[] | null => []),
  };
  return {
    runtime,
    emit: (event: any) => emit?.(event),
    appendLog: (event: any) => logListener?.(event),
    finish: () => finish?.(),
    fail: (err: Error) => fail?.(err),
  };
}

const logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  fatal: vi.fn(),
  trace: vi.fn(),
  child: vi.fn(),
  level: "debug",
  silent: vi.fn(),
};
const hubLogger = logger as unknown as ConstructorParameters<typeof ChatSessionHub>[0];

describe("ChatSessionHub", () => {
  it("keeps a run alive across socket replacement and replays its snapshot", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const firstEvents: any[] = [];
    const first = hub.attach(
      mock.runtime as never,
      "a1",
      "s1",
      (event) => firstEvents.push(event),
    );
    await first.ready;

    const run = first.sendMessage("hi");
    await vi.waitFor(() => expect(mock.runtime.sendMessage).toHaveBeenCalled());
    mock.emit({
      type: "message_update",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "partial" }],
      },
    });
    first.close();

    expect(mock.runtime.releaseSession).not.toHaveBeenCalled();

    const replayed: any[] = [];
    const second = hub.attach(
      mock.runtime as never,
      "a1",
      "s1",
      (event) => replayed.push(event),
    );
    await second.ready;

    expect(mock.runtime.restoreSession).toHaveBeenCalledTimes(1);
    expect(replayed).toEqual([
      { type: "session_ready", lastSeq: -1, replay: true, running: true },
      { type: "assistant_stream", streamId: "s1", text: "partial" },
    ]);

    mock.appendLog({ type: "turn/end", seq: 99, time: 1, data: { reason: "completed" } });
    mock.finish();
    await run;
    second.close();

    expect(mock.runtime.releaseSession).toHaveBeenCalledWith("s1");
  });

  it("routes retryLastTurn to the runtime and publishes persisted events as session_event", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const events: any[] = [];
    const attachment = hub.attach(
      mock.runtime as never,
      "a1",
      "s1",
      (event) => events.push(event),
    );
    await attachment.ready;
    events.length = 0;

    const run = attachment.retryLastTurn();
    await vi.waitFor(() => expect(mock.runtime.retryLastTurn).toHaveBeenCalled());
    mock.appendLog({ type: "turn/end", seq: 99, time: 1, data: { reason: "completed" } });
    mock.finish();
    await run;

    expect(mock.runtime.retryLastTurn).toHaveBeenCalledWith("s1", expect.any(Function));
    expect(events).toEqual([
      {
        type: "session_event",
        event: { type: "turn/retried", seq: 0, time: 1, data: { abandonedSeqs: [] } },
      },
      {
        type: "session_event",
        event: { type: "turn/start", seq: 1, time: 1, data: {} },
      },
      {
        type: "session_event",
        event: { type: "turn/end", seq: 99, time: 1, data: { reason: "completed" } },
      },
    ]);
    attachment.close();
  });

  it("rejects retryLastTurn with ConflictError when a run is already active", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const attachment = hub.attach(
      mock.runtime as never,
      "a1",
      "s1",
      () => {},
    );
    await attachment.ready;

    const firstRun = attachment.sendMessage("hi");
    await vi.waitFor(() => expect(mock.runtime.sendMessage).toHaveBeenCalled());

    await expect(attachment.retryLastTurn()).rejects.toThrow(/already running/);

    mock.finish();
    await firstRun;
    attachment.close();
  });

  it("shrinks the run snapshot to in-flight state once messages and tools persist", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const first = hub.attach(mock.runtime as never, "a1", "s1", () => {});
    await first.ready;

    const run = first.sendMessage("hi");
    await vi.waitFor(() => expect(mock.runtime.sendMessage).toHaveBeenCalled());

    const userMessage = { role: "user", content: [{ type: "text", text: "hi" }] };
    mock.emit({ type: "message_start", message: userMessage });
    mock.emit({ type: "message_end", message: userMessage });

    const completed = { role: "assistant", content: [{ type: "text", text: "done" }] };
    mock.emit({ type: "message_start", message: completed });
    mock.emit({ type: "message_update", message: completed });
    mock.appendLog({ type: "assistant/message", seq: 5, time: 1, data: { message: completed } });

    const persistedTool = {
      role: "toolResult",
      toolCallId: "tc-done",
      toolName: "read_file",
      content: [{ type: "text", text: "data" }],
      isError: false,
    };
    mock.emit({ type: "tool_execution_start", toolCallId: "tc-done", toolName: "read_file", args: {} });
    mock.emit({ type: "tool_execution_update", toolCallId: "tc-done", toolName: "read_file", args: {}, partialResult: "x" });
    mock.appendLog({ type: "tool/result", seq: 6, time: 1, data: { message: persistedTool } });

    mock.emit({ type: "message_start", message: { role: "assistant", content: [] } });
    mock.emit({ type: "message_update", message: { role: "assistant", content: [{ type: "text", text: "running" }] } });
    mock.emit({ type: "tool_execution_start", toolCallId: "tc-live", toolName: "run_command", args: {} });
    mock.emit({ type: "tool_execution_update", toolCallId: "tc-live", toolName: "run_command", args: {}, partialResult: "y" });

    first.close();

    const replayed: any[] = [];
    const second = hub.attach(mock.runtime as never, "a1", "s1", (event) =>
      replayed.push(event),
    );
    await second.ready;

    expect(replayed).toEqual([
      { type: "session_ready", lastSeq: -1, replay: true, running: true },
      { type: "assistant_stream", streamId: "s2", text: "running" },
      {
        type: "tool_update",
        toolCallId: "tc-live",
        toolName: "run_command",
        args: {},
        partialResult: "y",
      },
    ]);

    mock.appendLog({ type: "turn/end", seq: 7, time: 1, data: { reason: "completed" } });
    mock.finish();
    await run;
    second.close();
  });

  it("withdrawLastTurn publishes turn/withdrawn session_event with the anchor seq", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const events: any[] = [];
    const attachment = hub.attach(mock.runtime as never, "a1", "s1", (event) =>
      events.push(event),
    );
    await attachment.ready;
    events.length = 0;

    await attachment.withdrawLastTurn();

    expect(mock.runtime.withdrawLastTurn).toHaveBeenCalledWith("s1");
    expect(events).toEqual([
      {
        type: "session_event",
        event: { type: "turn/withdrawn", seq: 0, time: 1, data: { seq: 4 } },
      },
    ]);
    attachment.close();
  });

  it("rejects withdrawLastTurn with ConflictError when a run is already active", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const attachment = hub.attach(mock.runtime as never, "a1", "s1", () => {});
    await attachment.ready;

    const run = attachment.sendMessage("hi");
    await vi.waitFor(() => expect(mock.runtime.sendMessage).toHaveBeenCalled());

    await expect(attachment.withdrawLastTurn()).rejects.toThrow(/already running/);

    mock.finish();
    await run;
    attachment.close();
  });

  it("isolates a failed subscriber from the core run callback", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const attachment = hub.attach(
      mock.runtime as never,
      "a1",
      "s1",
      () => {
        throw new Error("closed socket");
      },
    );
    await attachment.ready;

    const run = attachment.sendMessage("hi");
    await vi.waitFor(() => expect(mock.runtime.sendMessage).toHaveBeenCalled());
    expect(() => mock.emit({ type: "message_start", message: { role: "assistant" } })).not.toThrow();
    mock.finish();
    await expect(run).resolves.toBeUndefined();
  });

  it("startDetachedRun resolves before the run completes and publishes events to subscribers", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const events: any[] = [];
    const attachment = hub.attach(mock.runtime as never, "a1", "s1", (event) =>
      events.push(event),
    );
    await attachment.ready;
    events.length = 0;

    await hub.startDetachedRun(mock.runtime as never, "a1", "s1", "hi");

    expect(mock.runtime.sendMessage).toHaveBeenCalledWith("s1", "hi", [], expect.any(Function));
    expect(events).toContainEqual({
      type: "session_event",
      event: expect.objectContaining({ type: "turn/start" }),
    });
    expect(mock.runtime.releaseSession).not.toHaveBeenCalled();

    mock.appendLog({ type: "turn/end", seq: 4, time: 1, data: { reason: "completed" } });
    mock.finish();
    await vi.waitFor(() =>
      expect(events).toContainEqual({
        type: "session_event",
        event: { type: "turn/end", seq: 4, time: 1, data: { reason: "completed" } },
      }),
    );
    attachment.close();
  });

  it("startDetachedRun rejects with ConflictError when a run is already active", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const attachment = hub.attach(mock.runtime as never, "a1", "s1", () => {});
    await attachment.ready;

    const run = attachment.sendMessage("hi");
    await vi.waitFor(() => expect(mock.runtime.sendMessage).toHaveBeenCalled());

    await expect(
      hub.startDetachedRun(mock.runtime as never, "a1", "s1", "again"),
    ).rejects.toThrow(/already running/);

    mock.finish();
    await run;
    attachment.close();
  });

  it("startDetachedRun logs and publishes an error event when the detached run fails", async () => {
    const mock = createRuntime();
    mock.runtime.sendMessage.mockRejectedValue(new Error("provider down"));
    const hub = new ChatSessionHub(hubLogger);
    const events: any[] = [];
    const attachment = hub.attach(mock.runtime as never, "a1", "s1", (event) =>
      events.push(event),
    );
    await attachment.ready;
    events.length = 0;

    await expect(
      hub.startDetachedRun(mock.runtime as never, "a1", "s1", "hi"),
    ).resolves.toBeUndefined();

    await vi.waitFor(() =>
      expect(events).toContainEqual({
        type: "error",
        message: "provider down",
        code: "TRANSIENT",
      }),
    );
    expect(logger.error).toHaveBeenCalled();
    attachment.close();
  });

  it("startDetachedRun rethrows restore failures", async () => {
    const mock = createRuntime();
    mock.runtime.restoreSession.mockRejectedValue(new Error("no such session"));
    const hub = new ChatSessionHub(hubLogger);

    await expect(
      hub.startDetachedRun(mock.runtime as never, "a1", "s1", "hi"),
    ).rejects.toThrow("no such session");
  });

  it("sends session_ready with running state, since replay, and replay_done", async () => {
    const mock = createRuntime();
    mock.runtime.getActiveSessionEvents.mockReturnValue([
      { type: "user/message", seq: 8, time: 1, data: { message: { role: "user", content: "hi" } } },
      { type: "turn/start", seq: 9, time: 1, data: {} },
    ]);
    const hub = new ChatSessionHub(hubLogger);
    const events: any[] = [];
    const attachment = hub.attach(
      mock.runtime as never,
      "a1",
      "s1",
      (event) => events.push(event),
      { since: 7 },
    );
    await attachment.ready;

    expect(mock.runtime.getActiveSessionEvents).toHaveBeenCalledWith("s1");
    expect(events.map((event) => event.type)).toEqual([
      "session_ready",
      "replay_events",
      "replay_done",
    ]);
    expect(events[0]).toEqual({ type: "session_ready", lastSeq: 9, replay: true, running: true });
    expect(events[1].events.map((event: any) => event.seq)).toEqual([8, 9]);
    attachment.close();
  });

  it("skips the replay entirely when no since cursor is provided", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const events: any[] = [];
    const attachment = hub.attach(mock.runtime as never, "a1", "s1", (event) =>
      events.push(event),
    );
    await attachment.ready;

    expect(events).toEqual([
      { type: "session_ready", lastSeq: -1, replay: true, running: false },
    ]);
    attachment.close();
  });

  it("batches replay events in chunks of 200", async () => {
    const mock = createRuntime();
    mock.runtime.getActiveSessionEvents.mockReturnValue(
      Array.from({ length: 250 }, (_, i) => ({
        type: "turn/start",
        seq: i,
        time: 1,
        data: {},
      })),
    );
    const hub = new ChatSessionHub(hubLogger);
    const events: any[] = [];
    const attachment = hub.attach(
      mock.runtime as never,
      "a1",
      "s1",
      (event) => events.push(event),
      { since: -1 },
    );
    await attachment.ready;

    const batches = events.filter((event) => event.type === "replay_events");
    expect(batches.map((batch) => batch.events.length)).toEqual([200, 50]);
    expect(events.at(-1)?.type).toBe("replay_done");
    attachment.close();
  });

  it("echoes persisted user/message with clientId and trigger metadata to all subscribers", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const eventsA: any[] = [];
    const eventsB: any[] = [];
    const first = hub.attach(mock.runtime as never, "a1", "s1", (event) =>
      eventsA.push(event),
    );
    const second = hub.attach(mock.runtime as never, "a1", "s1", (event) =>
      eventsB.push(event),
    );
    await first.ready;
    await second.ready;
    eventsA.length = 0;
    eventsB.length = 0;

    const run = first.sendMessage("hi", [], "client-1");
    await vi.waitFor(() => expect(mock.runtime.sendMessage).toHaveBeenCalled());
    const persisted = {
      type: "user/message",
      seq: 5,
      time: 1,
      data: {
        message: { role: "user", content: "hi" },
      },
    };
    mock.appendLog(persisted);

    const expectedEcho = {
      type: "session_event",
      event: persisted,
      clientId: "client-1",
    };
    expect(eventsA).toContainEqual(expectedEcho);
    expect(eventsB).toContainEqual(expectedEcho);

    const triggered = {
      type: "user/message",
      seq: 6,
      time: 2,
      data: {
        message: { role: "user", content: "cron" },
        source: "triggered",
        triggerName: "t1",
      },
    };
    mock.appendLog(triggered);
    expect(eventsA).toContainEqual({ type: "session_event", event: triggered });
    expect(eventsB).toContainEqual({ type: "session_event", event: triggered });

    mock.finish();
    await run;
    first.close();
    second.close();
  });

  it("echoes user/message without clientId for detached runs", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const events: any[] = [];
    const attachment = hub.attach(mock.runtime as never, "a1", "s1", (event) =>
      events.push(event),
    );
    await attachment.ready;
    events.length = 0;

    await hub.startDetachedRun(mock.runtime as never, "a1", "s1", "hi");
    const persisted = {
      type: "user/message",
      seq: 3,
      time: 1,
      data: { message: { role: "user", content: "hi" } },
    };
    mock.appendLog(persisted);

    expect(events).toContainEqual({
      type: "session_event",
      event: persisted,
    });

    mock.appendLog({ type: "turn/end", seq: 4, time: 1, data: { reason: "completed" } });
    mock.finish();
    await vi.waitFor(() =>
      expect(events).toContainEqual({
        type: "session_event",
        event: { type: "turn/end", seq: 4, time: 1, data: { reason: "completed" } },
      }),
    );
    attachment.close();
  });

  it("does not leak clientId from a rejected send into later echoes", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const events: any[] = [];
    const first = hub.attach(mock.runtime as never, "a1", "s1", (event) =>
      events.push(event),
    );
    await first.ready;

    const run = first.sendMessage("hi");
    await vi.waitFor(() => expect(mock.runtime.sendMessage).toHaveBeenCalled());

    const second = hub.attach(mock.runtime as never, "a1", "s1", () => {});
    await second.ready;
    await expect(second.sendMessage("again", [], "client-b")).rejects.toThrow(
      /already running/,
    );

    const persisted = {
      type: "user/message",
      seq: 2,
      time: 1,
      data: { message: { role: "user", content: "hi" } },
    };
    mock.appendLog(persisted);
    const echo = events.find(
      (item) => item.type === "session_event" && item.event?.type === "user/message",
    );
    expect(echo).toEqual({
      type: "session_event",
      event: persisted,
    });

    mock.finish();
    await run;
    first.close();
    second.close();
  });

  it("broadcasts turn/retried session_event when the log records turn/retried", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const events: any[] = [];
    const attachment = hub.attach(mock.runtime as never, "a1", "s1", (event) =>
      events.push(event),
    );
    await attachment.ready;
    events.length = 0;

    const run = attachment.retryLastTurn();
    await vi.waitFor(() => expect(mock.runtime.retryLastTurn).toHaveBeenCalled());
    const retried = {
      type: "turn/retried",
      seq: 7,
      time: 1,
      data: { abandonedSeqs: [5, 6] },
    };
    mock.appendLog(retried);

    expect(events).toContainEqual({
      type: "session_event",
      event: retried,
    });

    mock.finish();
    await run;
    attachment.close();
  });

  it("streams ephemeral assistant_stream deltas and publishes persisted assistant/message and turn/end", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const events: any[] = [];
    const attachment = hub.attach(mock.runtime as never, "a1", "s1", (event) =>
      events.push(event),
    );
    await attachment.ready;
    events.length = 0;

    const run = attachment.sendMessage("hi");
    await vi.waitFor(() => expect(mock.runtime.sendMessage).toHaveBeenCalled());

    const assistantMessage = { role: "assistant", content: [{ type: "text", text: "hello" }] };
    mock.emit({ type: "message_start", message: { role: "assistant", content: [] } });
    mock.emit({ type: "message_update", message: assistantMessage });
    const persistedAssistant = {
      type: "assistant/message",
      seq: 9,
      time: 1,
      data: { message: assistantMessage },
    };
    mock.appendLog(persistedAssistant);
    const persistedEnd = {
      type: "turn/end",
      seq: 10,
      time: 1,
      data: { reason: "completed" },
    };
    mock.appendLog(persistedEnd);
    mock.finish();
    await run;

    expect(events).toContainEqual({ type: "assistant_stream", streamId: "s1", text: "" });
    expect(events).toContainEqual({ type: "assistant_stream", streamId: "s1", text: "hello" });
    expect(events).toContainEqual({ type: "session_event", event: persistedAssistant });
    expect(events).toContainEqual({ type: "session_event", event: persistedEnd });
    attachment.close();
  });

  it("keeps the in-flight run's clientId when a concurrent send hits ConflictError", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const events: any[] = [];
    const first = hub.attach(mock.runtime as never, "a1", "s1", (event) =>
      events.push(event),
    );
    await first.ready;

    const run = first.sendMessage("hi", [], "client-a");
    await vi.waitFor(() => expect(mock.runtime.sendMessage).toHaveBeenCalled());

    const second = hub.attach(mock.runtime as never, "a1", "s1", () => {});
    await second.ready;
    await expect(second.sendMessage("again", [], "client-b")).rejects.toThrow(
      /already running/,
    );

    const persisted = {
      type: "user/message",
      seq: 2,
      time: 1,
      data: { message: { role: "user", content: "hi" } },
    };
    mock.appendLog(persisted);
    expect(events).toContainEqual({
      type: "session_event",
      event: persisted,
      clientId: "client-a",
    });

    mock.finish();
    await run;
    first.close();
    second.close();
  });

  it("sends the full handshake sequence when attaching mid-run with a since cursor", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const liveEvents: any[] = [];
    const first = hub.attach(mock.runtime as never, "a1", "s1", (event) =>
      liveEvents.push(event),
    );
    await first.ready;
    liveEvents.length = 0;

    const run = first.sendMessage("hi");
    await vi.waitFor(() => expect(mock.runtime.sendMessage).toHaveBeenCalled());
    mock.runtime.getActiveSessionEvents.mockReturnValue([
      { type: "user/message", seq: 10, time: 1, data: { message: { role: "user", content: "hi" } } },
      { type: "turn/start", seq: 11, time: 1, data: {} },
    ]);
    mock.emit({ type: "message_update", message: { role: "assistant", content: [] } });

    const replayEvents: any[] = [];
    const second = hub.attach(
      mock.runtime as never,
      "a1",
      "s1",
      (event) => replayEvents.push(event),
      { since: 9 },
    );
    await second.ready;

    expect(replayEvents.map((event) => event.type)).toEqual([
      "session_ready",
      "replay_events",
      "replay_done",
      "assistant_stream",
    ]);
    expect(replayEvents[0]).toEqual({
      type: "session_ready",
      lastSeq: 11,
      replay: true,
      running: true,
    });

    mock.finish();
    await run;
    first.close();
    second.close();
  });

  it("resets openTurn in startRun finally when turn/end is never persisted", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const first = hub.attach(mock.runtime as never, "a1", "s1", () => {});
    await first.ready;

    const run = first.sendMessage("hi");
    await vi.waitFor(() => expect(mock.runtime.sendMessage).toHaveBeenCalled());
    mock.runtime.getActiveSessionEvents.mockReturnValue([
      { type: "turn/start", seq: 0, time: 1, data: {} },
    ]);
    mock.fail(new Error("abrupt crash before turn/end"));
    await expect(run).rejects.toThrow("abrupt crash before turn/end");

    const secondEvents: any[] = [];
    const second = hub.attach(mock.runtime as never, "a1", "s1", (event) =>
      secondEvents.push(event),
    );
    await second.ready;
    expect(secondEvents).toEqual([
      { type: "session_ready", lastSeq: 0, replay: true, running: false },
    ]);

    first.close();
    second.close();
    expect(mock.runtime.releaseSession).toHaveBeenCalledWith("s1");
  });

  it("rejects concurrent sendMessage/startDetachedRun/withdraw during an external turn without clearing openTurn", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const first = hub.attach(mock.runtime as never, "a1", "s1", () => {});
    await first.ready;

    mock.runtime.getActiveSessionEvents.mockReturnValue([
      { type: "turn/start", seq: 0, time: 1, data: {} },
    ]);
    mock.appendLog({ type: "turn/start", seq: 0, time: 1, data: {} });

    await expect(first.sendMessage("concurrent")).rejects.toBeInstanceOf(ConflictError);
    await expect(first.withdrawLastTurn()).rejects.toBeInstanceOf(ConflictError);
    await expect(
      hub.startDetachedRun(mock.runtime as never, "a1", "s1", "detached"),
    ).rejects.toBeInstanceOf(ConflictError);

    first.close();
    expect(mock.runtime.releaseSession).not.toHaveBeenCalled();

    const lateEvents: any[] = [];
    const late = hub.attach(mock.runtime as never, "a1", "s1", (event) => lateEvents.push(event));
    await late.ready;
    expect(lateEvents[0]).toEqual({
      type: "session_ready",
      lastSeq: 0,
      replay: true,
      running: true,
    });

    mock.appendLog({ type: "turn/end", seq: 1, time: 2, data: { reason: "completed" } });
    late.close();
    expect(mock.runtime.releaseSession).toHaveBeenCalledWith("s1");
  });

  it("does not attach pendingClientId to triggered user/message events", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const received: any[] = [];
    const attachment = hub.attach(mock.runtime as never, "a1", "s1", (event) =>
      received.push(event),
    );
    await attachment.ready;
    received.length = 0;

    const run = attachment.sendMessage("user msg", undefined, "client-1");
    await vi.waitFor(() => expect(mock.runtime.sendMessage).toHaveBeenCalled());
    mock.appendLog({
      type: "user/message",
      seq: 0,
      time: 1,
      data: { message: { role: "user", content: "cron", timestamp: 1 }, source: "triggered", triggerName: "daily" },
    });
    mock.appendLog({
      type: "user/message",
      seq: 1,
      time: 2,
      data: { message: { role: "user", content: "user msg", timestamp: 2 } },
    });
    mock.finish();
    await run;

    expect(received[1]).toEqual({
      type: "session_event",
      event: {
        type: "user/message",
        seq: 0,
        time: 1,
        data: { message: { role: "user", content: "cron", timestamp: 1 }, source: "triggered", triggerName: "daily" },
      },
    });
    expect(received[2]).toEqual({
      type: "session_event",
      event: {
        type: "user/message",
        seq: 1,
        time: 2,
        data: { message: { role: "user", content: "user msg", timestamp: 2 } },
      },
      clientId: "client-1",
    });
    attachment.close();
  });

  it("unsubscribes the log listener when the channel is cleaned up", async () => {
    const mock = createRuntime();
    const unsubscribe = vi.fn();
    mock.runtime.subscribeSessionEvents.mockReturnValue(unsubscribe);
    const hub = new ChatSessionHub(hubLogger);
    const attachment = hub.attach(mock.runtime as never, "a1", "s1", () => {});
    await attachment.ready;
    expect(mock.runtime.subscribeSessionEvents).toHaveBeenCalledWith(
      "s1",
      expect.any(Function),
    );

    attachment.close();

    expect(mock.runtime.releaseSession).toHaveBeenCalledWith("s1");
    expect(unsubscribe).toHaveBeenCalled();
  });

  it("closeRuntime rejects later attaches and keeps other runtimes independent", async () => {
    const first = createRuntime();
    const second = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    const attachment = hub.attach(first.runtime as never, "a1", "s1", () => {});
    await attachment.ready;

    hub.closeRuntime(first.runtime as never);

    expect(() => hub.attach(first.runtime as never, "a1", "s1", () => {})).toThrow(
      /not available/,
    );
    await expect(
      hub.startDetachedRun(first.runtime as never, "a1", "s1", "hi"),
    ).rejects.toThrow(/not available/);

    const next = hub.attach(second.runtime as never, "a1", "s1", () => {});
    await next.ready;
    expect(second.runtime.restoreSession).toHaveBeenCalledTimes(1);
    next.close();
  });

  it("close latches admission even for runtimes that never created a channel", async () => {
    const mock = createRuntime();
    const hub = new ChatSessionHub(hubLogger);
    hub.close();
    hub.close();

    expect(() => hub.attach(mock.runtime as never, "a1", "s1", () => {})).toThrow(
      /shutting down/,
    );
    expect(mock.runtime.restoreSession).not.toHaveBeenCalled();
  });
});
