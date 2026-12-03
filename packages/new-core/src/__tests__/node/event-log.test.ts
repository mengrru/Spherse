import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import Database from "better-sqlite3";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { SqliteSessionStore } from "../../node/sqlite-session-store.js";
import { SessionEventLog } from "../../services/sessions/event-log.js";
import { EVENT_SCHEMA_VERSION } from "../../services/sessions/events.js";

function failingAfter(store: SqliteSessionStore, succeedTimes: number, message: string): SqliteSessionStore {
  const shadow = Object.create(store) as SqliteSessionStore;
  let calls = 0;
  shadow.appendEvents = (id, events, version) => {
    calls += 1;
    if (calls === succeedTimes + 1) throw new Error(message);
    store.appendEvents(id, events, version);
  };
  return shadow;
}

describe("SessionEventLog", () => {
  let tmpDir: string;
  let store: SqliteSessionStore;
  let sessionId: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wb-event-log-"));
    store = new SqliteSessionStore(path.join(tmpDir, "sessions.db"), "agent-1");
    sessionId = store.createSession();
  });

  afterEach(() => {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("appends events with contiguous seq starting at 0", () => {
    const log = SessionEventLog.open(store, sessionId);
    const first = log.append("turn/start", {});
    expect(first.seq).toBe(0);
    expect(first.type).toBe("turn/start");
    const second = log.append("turn/end", { reason: "completed" });
    expect(second.seq).toBe(1);

    const persisted = store.readEvents(sessionId);
    expect(persisted.map((e) => [e.type, e.seq])).toEqual([
      ["turn/start", 0],
      ["turn/end", 1],
    ]);
  });

  it("appends a semantic batch atomically with contiguous seq", () => {
    const log = SessionEventLog.open(store, sessionId);
    const events = log.appendBatch([
      {
        type: "user/message",
        data: { message: { role: "user", content: "hello", timestamp: 1 } },
      },
      { type: "turn/start", data: {} },
    ]);

    expect(events.map((event) => event.seq)).toEqual([0, 1]);
    expect(store.readEvents(sessionId).map((event) => event.type)).toEqual([
      "user/message",
      "turn/start",
    ]);
  });

  it("appends nothing and notifies nobody for an empty batch", () => {
    const onCommit = vi.fn();
    const log = SessionEventLog.open(store, sessionId, { onCommit });

    expect(log.appendBatch([])).toEqual([]);
    expect(onCommit).not.toHaveBeenCalled();
    expect(log.events).toEqual([]);
  });

  it("notifies subscribers and survives listener errors", () => {
    const log = SessionEventLog.open(store, sessionId);
    const heard: string[] = [];
    const badListener = vi.fn(() => {
      throw new Error("boom");
    });
    log.subscribe(badListener);
    log.subscribe((e) => heard.push(e.type));

    log.append("turn/start", {});
    log.append("turn/end", { reason: "aborted" });

    expect(badListener).toHaveBeenCalledTimes(2);
    expect(heard).toEqual(["turn/start", "turn/end"]);
  });

  it("unsubscribe stops notifications", () => {
    const log = SessionEventLog.open(store, sessionId);
    const heard: string[] = [];
    const dispose = log.subscribe((e) => heard.push(e.type));
    log.append("turn/start", {});
    dispose();
    log.append("turn/end", { reason: "completed" });
    expect(heard).toEqual(["turn/start"]);
  });

  it("invokes onCommit per event after the store write and before subscribers", () => {
    const order: string[] = [];
    const onCommit = vi.fn((event: { seq: number }) => {
      order.push(`commit:${event.seq}:${store.readEvents(sessionId).length}`);
    });
    const log = SessionEventLog.open(store, sessionId, { onCommit });
    log.subscribe((event) => order.push(`listener:${event.seq}`));

    const committed = log.appendBatch([
      { type: "user/message", data: { message: { role: "user", content: "q", timestamp: 1 } } },
      { type: "turn/start", data: {} },
    ]);

    expect(committed.map((event) => event.seq)).toEqual([0, 1]);
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(order).toEqual(["commit:0:2", "listener:0", "commit:1:2", "listener:1"]);
  });

  it("survives an onCommit failure without skipping subscribers or later events", () => {
    const heard: string[] = [];
    const onCommit = vi.fn((event: { seq: number }) => {
      if (event.seq === 0) throw new Error("observer boom");
      heard.push(`commit:${event.seq}`);
    });
    const log = SessionEventLog.open(store, sessionId, { onCommit });
    log.subscribe((event) => heard.push(`listener:${event.seq}`));

    log.append("turn/start", {});
    log.append("turn/end", { reason: "completed" });

    expect(heard).toEqual(["listener:0", "commit:1", "listener:1"]);
    expect(store.readEvents(sessionId)).toHaveLength(2);
  });

  it("does not notify onCommit when the store rejects the batch", () => {
    const onCommit = vi.fn();
    const heard: string[] = [];
    const failing = SessionEventLog.open(failingAfter(store, 0, "EIO: simulated disk full"), sessionId, { onCommit });
    failing.subscribe((event) => heard.push(event.type));

    expect(() =>
      failing.appendBatch([
        { type: "user/message", data: { message: { role: "user", content: "q", timestamp: 1 } } },
        { type: "turn/start", data: {} },
      ]),
    ).toThrow(/EIO/);

    expect(onCommit).not.toHaveBeenCalled();
    expect(heard).toEqual([]);
    expect(failing.events).toEqual([]);
    expect(store.readEvents(sessionId)).toEqual([]);
  });

  it("open reloads persisted events and continues seq", () => {
    const log1 = SessionEventLog.open(store, sessionId);
    log1.append("turn/start", {});
    log1.append("turn/end", { reason: "completed" });

    const log2 = SessionEventLog.open(store, sessionId);
    expect(log2.events.length).toBe(2);
    const next = log2.append("turn/start", {});
    expect(next.seq).toBe(2);

    const persisted = store.readEvents(sessionId);
    expect(persisted.length).toBe(3);
    expect(persisted[2].seq).toBe(2);
  });

  it("rolls back memory when a stale concurrent log loses the seq race", () => {
    const first = SessionEventLog.open(store, sessionId);
    const stale = SessionEventLog.open(store, sessionId);
    first.append("turn/start", {});

    expect(() => stale.append("turn/start", {})).toThrow(/must continue/);
    expect(stale.events).toEqual([]);
    expect(store.readEvents(sessionId)).toHaveLength(1);
  });

  it("rolls back the whole in-memory batch when the store rejects a later event", () => {
    const failing = SessionEventLog.open(failingAfter(store, 1, "EIO: simulated disk full"), sessionId);
    failing.append("turn/start", {});

    expect(() =>
      failing.appendBatch([
        { type: "user/message", data: { message: { role: "user", content: "q", timestamp: 1 } } },
        { type: "turn/start", data: {} },
      ]),
    ).toThrow(/EIO/);

    expect(failing.events.map((event) => event.type)).toEqual(["turn/start"]);
    expect(store.readEvents(sessionId).map((event) => event.type)).toEqual(["turn/start"]);
    expect(failing.append("turn/end", { reason: "completed" }).seq).toBe(1);
  });

  it("open rejects corrupt non-contiguous event sequences", () => {
    const log = SessionEventLog.open(store, sessionId);
    log.append("turn/start", {});
    store.close();

    const raw = new Database(path.join(tmpDir, "sessions.db"));
    raw.exec(
      `UPDATE events SET seq = 5 WHERE session_id = '${sessionId}' AND seq = 0`,
    );
    raw.close();

    store = new SqliteSessionStore(path.join(tmpDir, "sessions.db"), "agent-1");
    expect(() => SessionEventLog.open(store, sessionId)).toThrow(/Corrupt event log/);
  });

  it("persists with the current schema version", () => {
    const log = SessionEventLog.open(store, sessionId);
    log.append("turn/start", {});
    const raw = new Database(path.join(tmpDir, "sessions.db"));
    const row = raw
      .prepare(`SELECT schema_version FROM events WHERE session_id = ?`)
      .get(sessionId) as { schema_version: number };
    raw.close();
    expect(row.schema_version).toBe(EVENT_SCHEMA_VERSION);
  });
});
