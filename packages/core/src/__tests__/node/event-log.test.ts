import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ConflictError } from "../../errors.js";
import { NodeFsPort } from "../../node/node-fs-port.js";
import { JsonlSessionStore } from "../../store/jsonl-session-store.js";
import { SessionEventLog } from "../../services/sessions/event-log.js";
import { EVENT_SCHEMA_VERSION } from "../../services/sessions/events.js";

function failingAfter(store: JsonlSessionStore, succeedTimes: number, message: string): JsonlSessionStore {
  const shadow = Object.create(store) as JsonlSessionStore;
  let calls = 0;
  shadow.appendEvents = async (id, events, version) => {
    calls += 1;
    if (calls === succeedTimes + 1) throw new Error(message);
    await store.appendEvents(id, events, version);
  };
  return shadow;
}

describe("SessionEventLog", () => {
  let tmpDir: string;
  let fsPort: NodeFsPort;
  let store: JsonlSessionStore;
  let sessionId: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wb-event-log-"));
    fsPort = new NodeFsPort(tmpDir);
    store = new JsonlSessionStore(fsPort, ".spherse/agents/agent-1", "agent-1");
    sessionId = await store.createSession();
  });

  afterEach(async () => {
    await store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("appends events with contiguous seq starting at 0", async () => {
    const log = await SessionEventLog.open(store, sessionId);
    const first = log.append("turn/start", {});
    expect(first.seq).toBe(0);
    expect(first.type).toBe("turn/start");
    const second = log.append("turn/end", { reason: "completed" });
    expect(second.seq).toBe(1);
    await log.flush();

    const persisted = await store.readEvents(sessionId);
    expect(persisted.map((e) => [e.type, e.seq])).toEqual([
      ["turn/start", 0],
      ["turn/end", 1],
    ]);
  });

  it("appends a semantic batch atomically with contiguous seq", async () => {
    const log = await SessionEventLog.open(store, sessionId);
    const events = await log.appendBatchAndFlush([
      {
        type: "user/message",
        data: { message: { role: "user", content: "hello", timestamp: 1 } },
      },
      { type: "turn/start", data: {} },
    ]);

    expect(events.map((event) => event.seq)).toEqual([0, 1]);
    expect((await store.readEvents(sessionId)).map((event) => event.type)).toEqual([
      "user/message",
      "turn/start",
    ]);
  });

  it("appends nothing and notifies nobody for an empty batch", async () => {
    const onCommit = vi.fn();
    const log = await SessionEventLog.open(store, sessionId, { onCommit });

    expect(log.appendBatch([])).toEqual([]);
    expect(await log.appendBatchAndFlush([])).toEqual([]);
    expect(onCommit).not.toHaveBeenCalled();
    expect(log.events).toEqual([]);
  });

  it("notifies subscribers and survives listener errors", async () => {
    const log = await SessionEventLog.open(store, sessionId);
    const heard: string[] = [];
    const badListener = vi.fn(() => {
      throw new Error("boom");
    });
    log.subscribe(badListener);
    log.subscribe((e) => heard.push(e.type));

    log.append("turn/start", {});
    log.append("turn/end", { reason: "aborted" });
    await log.flush();

    expect(badListener).toHaveBeenCalledTimes(2);
    expect(heard).toEqual(["turn/start", "turn/end"]);
  });

  it("unsubscribe stops notifications", async () => {
    const log = await SessionEventLog.open(store, sessionId);
    const heard: string[] = [];
    const dispose = log.subscribe((e) => heard.push(e.type));
    log.append("turn/start", {});
    dispose();
    log.append("turn/end", { reason: "completed" });
    await log.flush();
    expect(heard).toEqual(["turn/start"]);
  });

  it("invokes onCommit per event after the store write and before subscribers on appendBatchAndFlush", async () => {
    const order: string[] = [];
    const onCommit = vi.fn((event: { seq: number }) => {
      order.push(`commit:${event.seq}`);
    });
    const log = await SessionEventLog.open(store, sessionId, { onCommit });
    log.subscribe((event) => order.push(`listener:${event.seq}`));

    const committed = await log.appendBatchAndFlush([
      { type: "user/message", data: { message: { role: "user", content: "q", timestamp: 1 } } },
      { type: "turn/start", data: {} },
    ]);

    expect(committed.map((event) => event.seq)).toEqual([0, 1]);
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(order).toEqual(["commit:0", "listener:0", "commit:1", "listener:1"]);
    expect(await store.readEvents(sessionId)).toHaveLength(2);
  });

  it("survives an onCommit failure without skipping subscribers or later events", async () => {
    const heard: string[] = [];
    const onCommit = vi.fn((event: { seq: number }) => {
      if (event.seq === 0) throw new Error("observer boom");
      heard.push(`commit:${event.seq}`);
    });
    const log = await SessionEventLog.open(store, sessionId, { onCommit });
    log.subscribe((event) => heard.push(`listener:${event.seq}`));

    await log.appendAndFlush("turn/start", {});
    await log.appendAndFlush("turn/end", { reason: "completed" });

    expect(heard).toEqual(["listener:0", "commit:1", "listener:1"]);
    expect(await store.readEvents(sessionId)).toHaveLength(2);
  });

  it("does not mutate memory or notify onCommit when appendBatchAndFlush fails", async () => {
    const onCommit = vi.fn();
    const heard: string[] = [];
    const failing = await SessionEventLog.open(failingAfter(store, 0, "EIO: simulated disk full"), sessionId, { onCommit });
    failing.subscribe((event) => heard.push(event.type));

    await expect(
      failing.appendBatchAndFlush([
        { type: "user/message", data: { message: { role: "user", content: "q", timestamp: 1 } } },
        { type: "turn/start", data: {} },
      ]),
    ).rejects.toThrow(/EIO/);

    expect(onCommit).not.toHaveBeenCalled();
    expect(heard).toEqual([]);
    expect(failing.events).toEqual([]);
    expect(failing.hasWriteError).toBe(false);
    expect(await store.readEvents(sessionId)).toEqual([]);
  });

  it("open reloads persisted events and continues seq", async () => {
    const log1 = await SessionEventLog.open(store, sessionId);
    await log1.appendAndFlush("turn/start", {});
    await log1.appendAndFlush("turn/end", { reason: "completed" });

    const log2 = await SessionEventLog.open(store, sessionId);
    expect(log2.events.length).toBe(2);
    const next = await log2.appendAndFlush("turn/start", {});
    expect(next.seq).toBe(2);

    const persisted = await store.readEvents(sessionId);
    expect(persisted.length).toBe(3);
    expect(persisted[2].seq).toBe(2);
  });

  it("does not mutate memory when a stale concurrent log loses the seq race on appendAndFlush", async () => {
    const first = await SessionEventLog.open(store, sessionId);
    const stale = await SessionEventLog.open(store, sessionId);
    await first.appendAndFlush("turn/start", {});

    await expect(stale.appendAndFlush("turn/start", {})).rejects.toThrow(/must continue/);
    expect(stale.events).toEqual([]);
    expect(await store.readEvents(sessionId)).toHaveLength(1);
  });

  it("keeps log healthy and intact when a transactional write fails after an earlier success", async () => {
    const failing = await SessionEventLog.open(failingAfter(store, 1, "EIO: simulated disk full"), sessionId);
    await failing.appendAndFlush("turn/start", {});

    await expect(
      failing.appendBatchAndFlush([
        { type: "user/message", data: { message: { role: "user", content: "q", timestamp: 1 } } },
        { type: "turn/start", data: {} },
      ]),
    ).rejects.toThrow(/EIO/);

    expect(failing.events.map((event) => event.type)).toEqual(["turn/start"]);
    expect((await store.readEvents(sessionId)).map((event) => event.type)).toEqual(["turn/start"]);
    expect((await failing.appendAndFlush("turn/end", { reason: "completed" })).seq).toBe(1);
  });

  it("marks write error, triggers onPersistError and short-circuits queued writes on streaming append failure", async () => {
    const onPersistError = vi.fn();
    const failing = await SessionEventLog.open(failingAfter(store, 0, "EIO: stream fail"), sessionId, {
      onPersistError,
    });

    failing.append("turn/start", {});
    failing.append("turn/end", { reason: "completed" });

    await expect(failing.flush()).rejects.toThrow(/EIO: stream fail/);
    expect(failing.hasWriteError).toBe(true);
    expect(failing.writeError).toBeInstanceOf(Error);
    expect(onPersistError).toHaveBeenCalledTimes(1);
    expect(await store.readEvents(sessionId)).toEqual([]);
  });

  it("open rejects corrupt non-contiguous event sequences", async () => {
    const log = await SessionEventLog.open(store, sessionId);
    await log.appendAndFlush("turn/start", {});
    await store.close();

    const chunkPath = path.join(tmpDir, ".spherse", "agents", "agent-1", "sessions", sessionId, "00000000.jsonl");
    const rawLine = JSON.parse(fs.readFileSync(chunkPath, "utf-8").trim()) as Record<string, unknown>;
    rawLine.seq = 5;
    fs.writeFileSync(chunkPath, `${JSON.stringify(rawLine)}\n`, "utf-8");

    store = new JsonlSessionStore(fsPort, ".spherse/agents/agent-1", "agent-1");
    await expect(SessionEventLog.open(store, sessionId)).rejects.toThrow(/Corrupt event log/);
  });

  it("persists with the current schema version", async () => {
    const log = await SessionEventLog.open(store, sessionId);
    await log.appendAndFlush("turn/start", {});

    const chunkPath = path.join(tmpDir, ".spherse", "agents", "agent-1", "sessions", sessionId, "00000000.jsonl");
    const rawLine = JSON.parse(fs.readFileSync(chunkPath, "utf-8").trim()) as { schemaVersion: number };
    expect(rawLine.schemaVersion).toBe(EVENT_SCHEMA_VERSION);
  });

  it("preserves contiguous seq when streaming append interleaves with an in-flight appendAndFlush", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const gated = Object.create(store) as JsonlSessionStore;
    let calls = 0;
    gated.appendEvents = async (id, events, version) => {
      calls += 1;
      if (calls === 1) await firstGate;
      await store.appendEvents(id, events, version);
    };

    const log = await SessionEventLog.open(gated, sessionId);
    const pendingA = log.appendAndFlush("control/requested", {
      requestId: "r1",
      kind: "approval",
      toolCallId: "tc1",
      toolName: "run_command",
      args: {},
    });
    const streamedB = log.append("turn/end", { reason: "completed" });
    expect(streamedB.seq).toBe(1);

    releaseFirst();
    const committedA = await pendingA;
    await log.flush();

    expect(committedA.seq).toBe(0);
    expect(log.events.map((e) => [e.type, e.seq])).toEqual([
      ["control/requested", 0],
      ["turn/end", 1],
    ]);
    expect((await store.readEvents(sessionId)).map((e) => [e.type, e.seq])).toEqual([
      ["control/requested", 0],
      ["turn/end", 1],
    ]);
  });

  it("marks write error and short-circuits streamed write when an earlier in-flight appendAndFlush fails", async () => {
    let rejectFirst!: (err: Error) => void;
    const firstGate = new Promise<void>((_resolve, reject) => {
      rejectFirst = reject;
    });
    const gated = Object.create(store) as JsonlSessionStore;
    let calls = 0;
    gated.appendEvents = async (id, events, version) => {
      calls += 1;
      if (calls === 1) {
        await firstGate;
      }
      await store.appendEvents(id, events, version);
    };

    const onPersistError = vi.fn();
    const log = await SessionEventLog.open(gated, sessionId, { onPersistError });
    const pendingA = log.appendAndFlush("control/requested", {
      requestId: "r1",
      kind: "approval",
      toolCallId: "tc1",
      toolName: "run_command",
      args: {},
    });
    const streamedB = log.append("turn/end", { reason: "completed" });
    expect(streamedB.seq).toBe(1);

    rejectFirst(new Error("EIO: transactional write failed"));
    await expect(pendingA).rejects.toThrow(/EIO: transactional write failed/);
    await expect(log.flush()).rejects.toThrow(/EIO: transactional write failed/);
    expect(log.hasWriteError).toBe(true);
    expect(onPersistError).toHaveBeenCalledTimes(1);
    expect(await store.readEvents(sessionId)).toEqual([]);
  });

  it("rolls back seqCursor and shifts queued appendAndFlush when an earlier transactional write fails with no streaming after", async () => {
    const failing = await SessionEventLog.open(failingAfter(store, 0, "EIO: first fails"), sessionId);
    const first = failing.appendAndFlush("turn/start", {});
    const second = failing.appendAndFlush("turn/end", { reason: "completed" });

    await expect(first).rejects.toThrow(/EIO: first fails/);
    const committedSecond = await second;
    expect(committedSecond.seq).toBe(0);
    expect(failing.hasWriteError).toBe(false);
    expect(failing.events.map((e) => [e.type, e.seq])).toEqual([["turn/end", 0]]);
    expect((await store.readEvents(sessionId)).map((e) => [e.type, e.seq])).toEqual([["turn/end", 0]]);
  });

  it("marks persistError and triggers onPersistError when appendBatchAndFlush hits ConflictError", async () => {
    const onPersistError = vi.fn();
    const conflicting = Object.create(store) as JsonlSessionStore;
    conflicting.appendEvents = async () => {
      throw new ConflictError("Concurrent append conflict");
    };
    const log = await SessionEventLog.open(conflicting, sessionId, { onPersistError });

    await expect(log.appendAndFlush("turn/start", {})).rejects.toBeInstanceOf(ConflictError);
    expect(log.hasWriteError).toBe(true);
    expect(log.events).toEqual([]);
    expect(onPersistError).toHaveBeenCalledTimes(1);
  });
});
