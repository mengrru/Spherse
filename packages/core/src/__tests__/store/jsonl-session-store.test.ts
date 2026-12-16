import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { FsPort } from "../../store/fs-port.js";
import { NodeFsPort } from "../../node/node-fs-port.js";
import { ConflictError, StoreClosedError } from "../../errors.js";
import type { SessionEvent } from "../../services/sessions/events.js";
import { SessionEventLog } from "../../services/sessions/event-log.js";
import { JsonlSessionStore } from "../../store/jsonl-session-store.js";
import type { SessionChangePayload } from "../../store/session-port.js";

function userMsg(text: string, timestamp: number): AgentMessage {
  return { role: "user", content: text, timestamp } as AgentMessage;
}

describe("JsonlSessionStore invariants", () => {
  let tmpDir: string;
  let fsPort: NodeFsPort;
  const relAgentDir = ".spherse/agents/writer-a1b2c3";

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsonl-session-test-"));
    fsPort = new NodeFsPort(tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("rolls over into immutable start-seq chunks using UTF-8 byte thresholds without splitting batches", async () => {
    const store = new JsonlSessionStore(fsPort, relAgentDir, "agent-1", { maxChunkBytes: 220 });
    const sessionId = await store.createSession("chunked");

    await store.appendEvents(
      sessionId,
      [
        { seq: 0, type: "user/message", time: 100, data: { message: userMsg("你好世界".repeat(15), 100) } },
        { seq: 1, type: "turn/start", time: 101, data: {} },
      ],
      1,
    );
    await store.appendEvents(
      sessionId,
      [
        { seq: 2, type: "user/message", time: 102, data: { message: userMsg("second chunk ".repeat(15), 102) } },
        { seq: 3, type: "turn/end", time: 103, data: { reason: "completed" } },
      ],
      1,
    );
    await store.appendEvents(
      sessionId,
      [{ seq: 4, type: "turn/start", time: 104, data: {} }],
      1,
    );

    const sessionDir = path.join(tmpDir, relAgentDir, "sessions", sessionId);
    const chunkFiles = fs
      .readdirSync(sessionDir)
      .filter((name) => name.endsWith(".jsonl"))
      .sort();
    expect(chunkFiles).toEqual(["00000000.jsonl", "00000002.jsonl", "00000004.jsonl"]);

    const afterOne = await store.readEventsAfter(sessionId, 1, 10);
    expect(afterOne.map((e) => e.seq)).toEqual([2, 3, 4]);

    const afterTwoLimited = await store.readEventsAfter(sessionId, 2, 1);
    expect(afterTwoLimited.map((e) => e.seq)).toEqual([3]);

    expect(await store.maxSeq(sessionId)).toBe(4);
    expect(await store.readEventCount(sessionId)).toBe(5);

    const reopened = new JsonlSessionStore(fsPort, relAgentDir, "agent-1", { maxChunkBytes: 220 });
    expect((await reopened.readEvents(sessionId)).map((e) => e.seq)).toEqual([0, 1, 2, 3, 4]);
    await store.close();
    await reopened.close();
  });

  it("repairs a torn trailing line on the last chunk and allows subsequent clean appends", async () => {
    const store = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    const sessionId = await store.createSession("crash");
    await store.appendEvents(
      sessionId,
      [
        { seq: 0, type: "turn/start", time: 1, data: {} },
        { seq: 1, type: "user/message", time: 2, data: { message: userMsg("saved", 2) } },
      ],
      1,
    );
    await store.close();

    const chunkPath = path.join(tmpDir, relAgentDir, "sessions", sessionId, "00000000.jsonl");
    fs.appendFileSync(chunkPath, '{"schemaVersion":1,"seq":2,"type":"turn/end"');

    const reopened = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    const events = await reopened.readEvents(sessionId);
    expect(events.map((e) => e.seq)).toEqual([0, 1]);

    await reopened.appendEvents(sessionId, [{ seq: 2, type: "turn/end", time: 3, data: { reason: "aborted" } }], 1);
    const afterAppend = await reopened.readEvents(sessionId);
    expect(afterAppend.map((e) => e.seq)).toEqual([0, 1, 2]);
    await reopened.close();
  });

  it("throws on corrupt middle line or unsupported future schemaVersion instead of silently truncating", async () => {
    const store = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    const sessionId = await store.createSession("corrupt");
    await store.appendEvents(
      sessionId,
      [
        { seq: 0, type: "turn/start", time: 1, data: {} },
        { seq: 1, type: "turn/end", time: 2, data: { reason: "completed" } },
      ],
      1,
    );
    await store.close();

    const chunkPath = path.join(tmpDir, relAgentDir, "sessions", sessionId, "00000000.jsonl");
    const lines = fs.readFileSync(chunkPath, "utf-8").trim().split("\n");
    fs.writeFileSync(chunkPath, `${lines[0]}\n{broken\n${lines[1]}\n`);

    const reopened = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    await expect(reopened.readEvents(sessionId)).rejects.toThrow(/Corrupt/i);
    await reopened.close();

    fs.writeFileSync(
      chunkPath,
      `${lines[0]}\n${JSON.stringify({ schemaVersion: 99, seq: 1, type: "turn/end", time: 2, data: { reason: "completed" } })}\n`,
    );
    const futureReader = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    await expect(futureReader.readEvents(sessionId)).rejects.toThrow(/schema_version=99/);
    await futureReader.close();
  });

  it("filters out abandoned seqs and archived sessions in searchMessages and orders hits by time desc", async () => {
    const store = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    const s1 = await store.createSession("older");
    const s2 = await store.createSession("newer");
    const archived = await store.createSession("archived");

    await store.appendEvents(
      s1,
      [
        { seq: 0, type: "user/message", time: 100, data: { message: userMsg("alpha beta", 100) } },
        { seq: 1, type: "user/message", time: 200, data: { message: userMsg("alpha withdrawn", 200) } },
        { seq: 2, type: "turn/withdrawn", time: 201, data: { seq: 1 } },
      ],
      1,
    );
    await store.appendEvents(
      s2,
      [{ seq: 0, type: "user/message", time: 300, data: { message: userMsg("alpha latest", 300) } }],
      1,
    );
    await store.appendEvents(
      archived,
      [{ seq: 0, type: "user/message", time: 400, data: { message: userMsg("alpha hidden", 400) } }],
      1,
    );
    await store.archiveSession(archived);

    const hits = await store.searchMessages("alpha", 10);
    expect(hits.map((h) => ({ id: h.sessionId, seq: h.seq }))).toEqual([
      { id: s2, seq: 0 },
      { id: s1, seq: 0 },
    ]);
    await store.close();
  });

  it("treats constructor agentId as authoritative regardless of meta.agentId and only fires onSessionChange for existing sessions", async () => {
    const changes: SessionChangePayload[] = [];
    const store = new JsonlSessionStore(fsPort, relAgentDir, "agent-current", {
      onSessionChange: (p) => changes.push(p),
    });

    await store.updateSessionTitle("missing-id", "noop");
    await store.archiveSession("missing-id");
    expect(changes).toEqual([]);

    const id = await store.createSession("hello");
    await store.close();

    const metaPath = path.join(tmpDir, relAgentDir, "sessions", id, "meta.json");
    const raw = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as Record<string, unknown>;
    raw.agentId = "different-legacy-agent-id";
    fs.writeFileSync(metaPath, JSON.stringify(raw));

    const reopened = new JsonlSessionStore(fsPort, relAgentDir, "agent-current");
    const list = await reopened.listSessions();
    expect(list).toHaveLength(1);
    expect(list[0].agentId).toBe("agent-current");
    await reopened.close();
  });

  it("serializes concurrent appends on the same session cleanly", async () => {
    const store = new JsonlSessionStore(fsPort, relAgentDir, "agent-1", { maxChunkBytes: 120 });
    const id = await store.createSession("concurrent");
    const ops: Array<Promise<void>> = [];
    for (let i = 0; i < 10; i += 1) {
      const event: SessionEvent = { seq: i, type: "user/message", time: 100 + i, data: { message: userMsg(`m-${i}`, 100 + i) } };
      ops.push(store.appendEvents(id, [event], 1));
    }
    await Promise.all(ops);
    expect((await store.readEvents(id)).map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    await store.close();
  });

  it("skips corrupt session metadata directories without breaking listSessions", async () => {
    const store = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    const validId = await store.createSession("valid");
    await store.close();

    const badDir = path.join(tmpDir, relAgentDir, "sessions", "broken-session");
    fs.mkdirSync(badDir, { recursive: true });
    fs.writeFileSync(path.join(badDir, "meta.json"), "{not-valid-json");

    const warn = vi.fn();
    const reopened = new JsonlSessionStore(fsPort, relAgentDir, "agent-1", {
      logger: {
        level: "warn",
        info: vi.fn(),
        warn,
        error: vi.fn(),
        debug: vi.fn(),
        trace: vi.fn(),
        fatal: vi.fn(),
        child: () => ({} as never),
      },
    });
    const list = await reopened.listSessions();
    expect(list.map((s) => s.id)).toEqual([validId]);
    expect(warn).toHaveBeenCalled();
    await reopened.close();
  });

  it("rewrites trailing empty line in the last chunk so subsequent appends do not corrupt the file", async () => {
    const store = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    const id = await store.createSession("trailing-blank");
    await store.appendEvents(id, [{ type: "turn/start", seq: 0, time: 100, data: {} }], 1);
    await store.close();

    const chunkPath = path.join(tmpDir, relAgentDir, "sessions", id, "00000000.jsonl");
    fs.appendFileSync(chunkPath, "\n", "utf-8");

    const reopened = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    expect((await reopened.readEvents(id)).map((e) => e.seq)).toEqual([0]);
    expect(fs.readFileSync(chunkPath, "utf-8").endsWith("\n\n")).toBe(false);

    await reopened.appendEvents(id, [{ type: "turn/end", seq: 1, time: 200, data: { reason: "completed" } }], 1);
    await reopened.close();

    const third = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    expect((await third.readEvents(id)).map((e) => e.seq)).toEqual([0, 1]);
    await third.close();
  });

  it("skips session directories whose meta.id does not match the directory name", async () => {
    const store = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    const validId = await store.createSession("valid");
    await store.close();

    const badDir = path.join(tmpDir, relAgentDir, "sessions", "dir-name-a");
    fs.mkdirSync(badDir, { recursive: true });
    fs.writeFileSync(
      path.join(badDir, "meta.json"),
      JSON.stringify({
        formatVersion: 1,
        id: "different-id-b",
        agentId: "agent-1",
        title: "spoofed",
        titleUpdatedAt: 10,
        status: "active",
        statusUpdatedAt: 10,
        source: "manual",
        createdAt: 10,
        updatedAt: 10,
        parentSessionId: null,
        forkSeq: null,
      }),
    );

    const warn = vi.fn();
    const reopened = new JsonlSessionStore(fsPort, relAgentDir, "agent-1", {
      logger: {
        level: "warn",
        info: vi.fn(),
        warn,
        error: vi.fn(),
        debug: vi.fn(),
        trace: vi.fn(),
        fatal: vi.fn(),
        child: () => ({} as never),
      },
    });
    expect((await reopened.listSessions()).map((s) => s.id)).toEqual([validId]);
    expect(warn).toHaveBeenCalled();
    await reopened.close();
  });

  it("lazily repairs stale meta.updatedAt when last event time is newer", async () => {
    const store = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    const id = await store.createSession("stale-meta");
    const futureTime = Date.now() + 60_000;
    await store.appendEvents(id, [{ type: "turn/start", seq: 0, time: futureTime, data: {} }], 1);
    await store.close();

    const metaPath = path.join(tmpDir, relAgentDir, "sessions", id, "meta.json");
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as { updatedAt: number };
    meta.updatedAt = 1000;
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));

    const reopened = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    expect((await reopened.getSession(id))?.updatedAt).toBe(1000);
    await reopened.readEvents(id);
    expect((await reopened.getSession(id))?.updatedAt).toBe(futureTime);
    const persistedMeta = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as { updatedAt: number };
    expect(persistedMeta.updatedAt).toBe(futureTime);
    await reopened.close();
  });

  it("reads CRLF chunks and repairs trailing CRLF blank lines cleanly", async () => {
    const store = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    const id = await store.createSession("crlf");
    await store.appendEvents(id, [{ type: "turn/start", seq: 0, time: 100, data: {} }], 1);
    await store.close();

    const chunkPath = path.join(tmpDir, relAgentDir, "sessions", id, "00000000.jsonl");
    const firstLine = fs.readFileSync(chunkPath, "utf-8").trim();
    fs.writeFileSync(chunkPath, `${firstLine}\r\n\r\n`, "utf-8");

    const reopened = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    expect((await reopened.readEvents(id)).map((e) => e.seq)).toEqual([0]);
    expect(fs.readFileSync(chunkPath, "utf-8")).toBe(`${firstLine}\n`);

    await reopened.appendEvents(id, [{ type: "turn/end", seq: 1, time: 200, data: { reason: "completed" } }], 1);
    await reopened.close();

    const third = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    expect((await third.readEvents(id)).map((e) => e.seq)).toEqual([0, 1]);
    await third.close();
  });

  it("throttles meta.json disk writes during burst appends while updating memory immediately and flushing on timer or close", async () => {
    vi.useFakeTimers();
    try {
      let metaWriteCount = 0;
      const countingFs: FsPort = Object.create(fsPort) as FsPort;
      countingFs.writeFile = async (relPath, content) => {
        if (relPath.endsWith("meta.json.spmeta.tmp") || relPath.endsWith("meta.json")) {
          metaWriteCount += 1;
        }
        return fsPort.writeFile(relPath, content);
      };

      const store = new JsonlSessionStore(countingFs, relAgentDir, "agent-1", {
        metaFlushIntervalMs: 5_000,
      });
      const id = await store.createSession("throttled");
      expect(metaWriteCount).toBe(1);

      vi.advanceTimersByTime(100);
      await store.appendEvents(id, [{ type: "turn/start", seq: 0, time: Date.now(), data: {} }], 1);
      vi.advanceTimersByTime(100);
      await store.appendEvents(id, [{ type: "user/message", seq: 1, time: Date.now(), data: { message: userMsg("hi", Date.now()) } }], 1);
      vi.advanceTimersByTime(100);
      const lastUpdatedAt = Date.now();
      await store.appendEvents(id, [{ type: "turn/end", seq: 2, time: lastUpdatedAt, data: { reason: "completed" } }], 1);

      expect(metaWriteCount).toBe(1);
      expect((await store.getSession(id))?.updatedAt).toBe(lastUpdatedAt);

      await vi.advanceTimersByTimeAsync(5_000);
      await vi.waitFor(() => expect(metaWriteCount).toBe(2));

      const metaPath = path.join(tmpDir, relAgentDir, "sessions", id, "meta.json");
      const flushedMeta = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as { updatedAt: number };
      expect(flushedMeta.updatedAt).toBe(lastUpdatedAt);

      vi.advanceTimersByTime(200);
      const closeUpdatedAt = Date.now();
      await store.appendEvents(id, [{ type: "turn/start", seq: 3, time: closeUpdatedAt, data: {} }], 1);
      expect(metaWriteCount).toBe(2);

      await Promise.all([store.close(), store.close()]);
      expect(metaWriteCount).toBe(3);
      const closedMeta = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as { updatedAt: number };
      expect(closedMeta.updatedAt).toBe(closeUpdatedAt);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not spin an infinite retry timer when throttled meta flush fails persistently", async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.fn();
      let failMetaWrites = false;
      let failedMetaAttempts = 0;
      const failingFs: FsPort = Object.create(fsPort) as FsPort;
      failingFs.writeFile = async (relPath, content) => {
        if (failMetaWrites && (relPath.endsWith("meta.json.spmeta.tmp") || relPath.endsWith("meta.json"))) {
          failedMetaAttempts += 1;
          throw new Error("ENOSPC: disk full");
        }
        return fsPort.writeFile(relPath, content);
      };

      const store = new JsonlSessionStore(failingFs, relAgentDir, "agent-1", {
        metaFlushIntervalMs: 1_000,
        logger: {
          level: "warn",
          info: vi.fn(),
          warn,
          error: vi.fn(),
          debug: vi.fn(),
          trace: vi.fn(),
          fatal: vi.fn(),
          child: () => ({} as never),
        },
      });
      const id = await store.createSession("flaky-meta");
      failMetaWrites = true;
      vi.advanceTimersByTime(250);
      const updatedTime = Date.now();
      await store.appendEvents(id, [{ type: "turn/start", seq: 0, time: updatedTime, data: {} }], 1);

      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => expect(failedMetaAttempts).toBe(1));
      await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));

      await vi.advanceTimersByTimeAsync(10_000);
      expect(failedMetaAttempts).toBe(1);
      expect(vi.getTimerCount()).toBe(0);

      failMetaWrites = false;
      await store.close();
      expect(failedMetaAttempts).toBe(1);
      const metaPath = path.join(tmpDir, relAgentDir, "sessions", id, "meta.json");
      const persisted = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as { updatedAt: number };
      expect(persisted.updatedAt).toBe(updatedTime);
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes throttled updatedAt immediately on updateSessionTitle and archiveSession without redundant timer rewrite", async () => {
    vi.useFakeTimers();
    try {
      let metaWriteCount = 0;
      const countingFs: FsPort = Object.create(fsPort) as FsPort;
      countingFs.writeFile = async (relPath, content) => {
        if (relPath.endsWith("meta.json.spmeta.tmp") || relPath.endsWith("meta.json")) {
          metaWriteCount += 1;
        }
        return fsPort.writeFile(relPath, content);
      };

      const store = new JsonlSessionStore(countingFs, relAgentDir, "agent-1", {
        metaFlushIntervalMs: 5_000,
      });
      const id = await store.createSession("initial");
      vi.advanceTimersByTime(100);
      const firstAppendTime = Date.now();
      await store.appendEvents(id, [{ type: "turn/start", seq: 0, time: firstAppendTime, data: {} }], 1);
      expect(metaWriteCount).toBe(1);

      await store.updateSessionTitle(id, "renamed");
      expect(metaWriteCount).toBe(2);
      const metaPath = path.join(tmpDir, relAgentDir, "sessions", id, "meta.json");
      const renamedMeta = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as { title: string; updatedAt: number };
      expect(renamedMeta.title).toBe("renamed");
      expect(renamedMeta.updatedAt).toBe(firstAppendTime);

      vi.advanceTimersByTime(100);
      const secondAppendTime = Date.now();
      await store.appendEvents(id, [{ type: "turn/end", seq: 1, time: secondAppendTime, data: { reason: "completed" } }], 1);
      expect(metaWriteCount).toBe(2);

      await store.archiveSession(id);
      expect(metaWriteCount).toBe(3);
      const archivedMeta = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as { status: string; updatedAt: number };
      expect(archivedMeta.status).toBe("archived");
      expect(archivedMeta.updatedAt).toBe(secondAppendTime);

      await vi.advanceTimersByTimeAsync(10_000);
      expect(metaWriteCount).toBe(3);
      await store.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("evicts oldest sessions from chunkCache/lastSeqCache under LRU cap and clears caches on archive", async () => {
    let readdirCalls = 0;
    const countingFs: FsPort = Object.create(fsPort) as FsPort;
    countingFs.readdir = async (relPath) => {
      if (relPath.includes("/sessions/")) {
        readdirCalls += 1;
      }
      return fsPort.readdir(relPath);
    };

    const store = new JsonlSessionStore(countingFs, relAgentDir, "agent-1", {
      maxCachedSessions: 2,
    });
    const s1 = await store.createSession("s1");
    const s2 = await store.createSession("s2");
    await store.appendEvents(s1, [{ type: "turn/start", seq: 0, time: 1, data: {} }], 1);
    await store.appendEvents(s2, [{ type: "turn/start", seq: 0, time: 2, data: {} }], 1);

    readdirCalls = 0;
    expect((await store.readEvents(s1)).map((e) => e.seq)).toEqual([0]);
    expect(readdirCalls).toBe(0);

    const s3 = await store.createSession("s3");
    await store.appendEvents(s3, [{ type: "turn/start", seq: 0, time: 3, data: {} }], 1);

    expect(await store.maxSeq(s2)).toBe(0);
    expect(readdirCalls).toBe(1);

    await store.archiveSession(s3);
    readdirCalls = 0;
    expect(await store.maxSeq(s3)).toBe(0);
    expect(readdirCalls).toBe(1);

    await store.close();
  });

  it("isolates corrupt session chunks during searchMessages while still propagating StoreClosedError", async () => {
    const store = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    const goodId = await store.createSession("good");
    const badId = await store.createSession("bad");
    await store.appendEvents(
      goodId,
      [{ type: "user/message", seq: 0, time: 100, data: { message: userMsg("searchable keyword", 100) } }],
      1,
    );
    await store.appendEvents(
      badId,
      [
        { type: "turn/start", seq: 0, time: 101, data: {} },
        { type: "user/message", seq: 1, time: 102, data: { message: userMsg("corrupt keyword", 102) } },
      ],
      1,
    );
    await store.close();

    const badChunk = path.join(tmpDir, relAgentDir, "sessions", badId, "00000000.jsonl");
    const lines = fs.readFileSync(badChunk, "utf-8").trim().split("\n");
    fs.writeFileSync(badChunk, `${lines[0]}\n{corrupt-middle\n${lines[1]}\n`, "utf-8");

    const warn = vi.fn();
    const reopened = new JsonlSessionStore(fsPort, relAgentDir, "agent-1", {
      logger: {
        level: "warn",
        info: vi.fn(),
        warn,
        error: vi.fn(),
        debug: vi.fn(),
        trace: vi.fn(),
        fatal: vi.fn(),
        child: () => ({} as never),
      },
    });
    const hits = await reopened.searchMessages("keyword", 10);
    expect(hits).toHaveLength(1);
    expect(hits[0].sessionId).toBe(goodId);
    expect(warn).toHaveBeenCalled();

    await expect(reopened.readEvents(badId)).rejects.toThrow(/Corrupt/i);

    await reopened.close();
    await expect(reopened.searchMessages("keyword", 10)).rejects.toBeInstanceOf(StoreClosedError);
  });

  it("rejects stale concurrent JsonlSessionStore appends via expectedSize CAS and writeFileIfMissing without duplicating seq", async () => {
    const storeA = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    const id = await storeA.createSession("race");

    const storeB = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    expect(await storeB.maxSeq(id)).toBeNull();

    await storeA.appendEvents(id, [{ seq: 0, type: "turn/start", time: 1, data: {} }], 1);
    await expect(
      storeB.appendEvents(id, [{ seq: 0, type: "turn/start", time: 2, data: {} }], 1),
    ).rejects.toBeInstanceOf(ConflictError);

    expect(await storeB.maxSeq(id)).toBe(0);
    await storeA.appendEvents(
      id,
      [{ seq: 1, type: "user/message", time: 3, data: { message: userMsg("from A", 3) } }],
      1,
    );
    await expect(
      storeB.appendEvents(id, [{ seq: 1, type: "turn/end", time: 4, data: { reason: "aborted" } }], 1),
    ).rejects.toBeInstanceOf(ConflictError);

    const fresh = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    expect((await fresh.readEvents(id)).map((e) => [e.seq, e.type])).toEqual([
      [0, "turn/start"],
      [1, "user/message"],
    ]);

    await storeA.close();
    await storeB.close();
    await fresh.close();
  });

  it("keeps appendEvents successful and schedules retry when post-append meta.json write fails", async () => {
    let failMeta = false;
    const warn = vi.fn();
    const flakyFs: FsPort = Object.create(fsPort) as FsPort;
    flakyFs.writeFile = async (relPath, content) => {
      if (failMeta && (relPath.endsWith("meta.json.spmeta.tmp") || relPath.endsWith("meta.json"))) {
        throw new Error("EIO: transient meta write failure");
      }
      return fsPort.writeFile(relPath, content);
    };

    const store = new JsonlSessionStore(flakyFs, relAgentDir, "agent-1", {
      metaFlushIntervalMs: 0,
      logger: {
        level: "warn",
        info: vi.fn(),
        warn,
        error: vi.fn(),
        debug: vi.fn(),
        trace: vi.fn(),
        fatal: vi.fn(),
        child: () => ({} as never),
      },
    });
    const id = await store.createSession("meta-resilient");
    const log = await SessionEventLog.open(store, id);

    failMeta = true;
    const first = await log.appendAndFlush("turn/start", {});
    expect(first.seq).toBe(0);
    expect(log.hasWriteError).toBe(false);
    expect(warn).toHaveBeenCalled();

    failMeta = false;
    const second = await log.appendAndFlush("turn/end", { reason: "completed" });
    expect(second.seq).toBe(1);
    expect((await store.readEvents(id)).map((e) => [e.seq, e.type])).toEqual([
      [0, "turn/start"],
      [1, "turn/end"],
    ]);
    await store.close();
  });

  it("self-heals duplicate seq 7 logs on readEvents, backs up corrupt chunk, and allows subsequent appends", async () => {
    const store = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    const id = await store.createSession("corrupt-dup-seq");
    const baseEvents: SessionEvent[] = [
      { seq: 0, type: "user/message", time: 1, data: { message: userMsg("m0", 1) } },
      { seq: 1, type: "turn/start", time: 2, data: {} },
      { seq: 2, type: "turn/end", time: 3, data: { reason: "completed" } },
      { seq: 3, type: "user/message", time: 4, data: { message: userMsg("m1", 4) } },
      { seq: 4, type: "turn/start", time: 5, data: {} },
      { seq: 5, type: "turn/end", time: 6, data: { reason: "completed" } },
      { seq: 6, type: "turn/start", time: 7, data: {} },
      { seq: 7, type: "turn/end", time: 8, data: { reason: "aborted" } },
    ];
    await store.appendEvents(id, baseEvents, 1);
    await store.close();

    const sessionDir = path.join(tmpDir, relAgentDir, "sessions", id);
    const chunkPath = path.join(sessionDir, "00000000.jsonl");
    const rawBefore = fs.readFileSync(chunkPath, "utf-8");
    const dupLine = JSON.stringify({
      schemaVersion: 1,
      seq: 7,
      type: "user/message",
      time: 9,
      data: { message: userMsg("recovered payload", 9) },
    });
    fs.appendFileSync(chunkPath, `${dupLine}\n`, "utf-8");

    const warn = vi.fn();
    const reopened = new JsonlSessionStore(fsPort, relAgentDir, "agent-1", {
      logger: {
        level: "warn",
        info: vi.fn(),
        warn,
        error: vi.fn(),
        debug: vi.fn(),
        trace: vi.fn(),
        fatal: vi.fn(),
        child: () => ({} as never),
      },
    });
    const repaired = await reopened.readEvents(id);
    expect(repaired.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(repaired[7].type).toBe("user/message");
    expect(warn).toHaveBeenCalled();

    const files = fs.readdirSync(sessionDir);
    const backup = files.find((name) => name.startsWith("00000000.jsonl.corrupt-"));
    expect(backup).toBeDefined();
    expect(fs.readFileSync(path.join(sessionDir, backup!), "utf-8")).toBe(`${rawBefore}${dupLine}\n`);

    await reopened.appendEvents(id, [{ seq: 8, type: "turn/end", time: 10, data: { reason: "aborted" } }], 1);
    await reopened.close();

    const third = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    expect((await third.readEvents(id)).map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    await third.close();
  });

  it("self-heals duplicate seq when accessed via maxSeq or readEventsAfter and cleans obsolete multi-chunk files", async () => {
    const store = new JsonlSessionStore(fsPort, relAgentDir, "agent-1", { maxChunkBytes: 180 });
    const id = await store.createSession("multi-chunk-heal");
    await store.appendEvents(
      id,
      [
        { seq: 0, type: "user/message", time: 1, data: { message: userMsg("a".repeat(80), 1) } },
        { seq: 1, type: "turn/start", time: 2, data: {} },
      ],
      1,
    );
    await store.appendEvents(
      id,
      [
        { seq: 2, type: "user/message", time: 3, data: { message: userMsg("b".repeat(80), 3) } },
        { seq: 3, type: "turn/end", time: 4, data: { reason: "completed" } },
      ],
      1,
    );
    await store.close();

    const sessionDir = path.join(tmpDir, relAgentDir, "sessions", id);
    const chunk0 = path.join(sessionDir, "00000000.jsonl");
    const chunk2 = path.join(sessionDir, "00000002.jsonl");
    fs.appendFileSync(
      chunk0,
      `${JSON.stringify({ schemaVersion: 1, seq: 1, type: "turn/start", time: 2, data: {} })}\n`,
      "utf-8",
    );
    fs.appendFileSync(
      chunk2,
      `${JSON.stringify({ schemaVersion: 1, seq: 3, type: "turn/end", time: 5, data: { reason: "aborted" } })}\n`,
      "utf-8",
    );

    const viaAfter = new JsonlSessionStore(fsPort, relAgentDir, "agent-1", { maxChunkBytes: 180 });
    const tail = await viaAfter.readEventsAfter(id, 1, 1);
    expect(tail.map((e) => [e.seq, e.type])).toEqual([[2, "user/message"]]);
    expect((await viaAfter.readEvents(id)).map((e) => e.seq)).toEqual([0, 1, 2, 3]);
    await viaAfter.close();

    const coldSeedStore = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    const idColdMax = await coldSeedStore.createSession("cold-max-seq-heal");
    await coldSeedStore.appendEvents(
      idColdMax,
      [
        { seq: 0, type: "turn/start", time: 1, data: {} },
        { seq: 1, type: "turn/end", time: 2, data: { reason: "aborted" } },
      ],
      1,
    );
    await coldSeedStore.close();
    const coldChunkPath = path.join(tmpDir, relAgentDir, "sessions", idColdMax, "00000000.jsonl");
    fs.appendFileSync(
      coldChunkPath,
      `${JSON.stringify({ schemaVersion: 1, seq: 1, type: "turn/end", time: 3, data: { reason: "completed" } })}\n`,
      "utf-8",
    );
    const viaColdMax = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    expect(await viaColdMax.maxSeq(idColdMax)).toBe(1);
    const healedCold = await viaColdMax.readEvents(idColdMax);
    expect(healedCold).toHaveLength(2);
    expect(healedCold[1].type === "turn/end" && healedCold[1].data.reason).toBe("completed");
    await viaColdMax.close();

    const store2 = new JsonlSessionStore(fsPort, relAgentDir, "agent-1", { maxChunkBytes: 180 });
    const id2 = await store2.createSession("multi-chunk-shift");
    await store2.appendEvents(
      id2,
      [
        { seq: 0, type: "user/message", time: 1, data: { message: userMsg("x".repeat(80), 1) } },
        { seq: 1, type: "turn/start", time: 2, data: {} },
      ],
      1,
    );
    await store2.appendEvents(
      id2,
      [{ seq: 2, type: "user/message", time: 3, data: { message: userMsg("y".repeat(80), 3) } }],
      1,
    );
    await store2.close();

    const dir2 = path.join(tmpDir, relAgentDir, "sessions", id2);
    fs.appendFileSync(
      path.join(dir2, "00000000.jsonl"),
      `${JSON.stringify({ schemaVersion: 1, seq: 1, type: "user/message", time: 2, data: { message: userMsg("extra".repeat(20), 2) } })}\n`,
      "utf-8",
    );

    const opsLog: string[] = [];
    const trackedFs: FsPort = Object.create(fsPort) as FsPort;
    trackedFs.rename = async (from, to) => {
      if (to.endsWith(".jsonl")) opsLog.push(`write:${path.basename(to)}`);
      return fsPort.rename(from, to);
    };
    trackedFs.unlink = async (rel) => {
      if (rel.endsWith(".jsonl")) opsLog.push(`unlink:${path.basename(rel)}`);
      return fsPort.unlink(rel);
    };

    const reopened2 = new JsonlSessionStore(trackedFs, relAgentDir, "agent-1", { maxChunkBytes: 180 });
    const healed2 = await reopened2.readEvents(id2);
    expect(healed2.map((e) => e.seq)).toEqual([0, 1, 2, 3]);
    expect(opsLog).toEqual([
      "write:00000001.jsonl",
      "write:00000003.jsonl",
      "write:00000000.jsonl",
      "unlink:00000002.jsonl",
    ]);
    const activeChunks = fs.readdirSync(dir2).filter((name) => /^\d+\.jsonl$/.test(name)).sort();
    expect(activeChunks).toEqual(["00000000.jsonl", "00000001.jsonl", "00000003.jsonl"]);
    const backups2 = fs.readdirSync(dir2).filter((name) => name.includes(".jsonl.corrupt-"));
    expect(backups2).toHaveLength(2);
    await reopened2.close();

    const storeFail = new JsonlSessionStore(fsPort, relAgentDir, "agent-1");
    const idFail = await storeFail.createSession("repair-write-fail");
    await storeFail.appendEvents(idFail, [{ seq: 0, type: "turn/start", time: 1, data: {} }], 1);
    await storeFail.close();
    fs.appendFileSync(
      path.join(tmpDir, relAgentDir, "sessions", idFail, "00000000.jsonl"),
      `${JSON.stringify({ schemaVersion: 1, seq: 0, type: "turn/start", time: 1, data: {} })}\n`,
      "utf-8",
    );
    let failNextTrim = true;
    const failingRepairFs: FsPort = Object.create(fsPort) as FsPort;
    failingRepairFs.writeFile = async (relPath, content) => {
      if (failNextTrim && relPath.endsWith(".sptrim.tmp")) {
        failNextTrim = false;
        throw new Error("ENOSPC: simulated repair rewrite failure");
      }
      return fsPort.writeFile(relPath, content);
    };
    const repairRetryStore = new JsonlSessionStore(failingRepairFs, relAgentDir, "agent-1");
    await expect(repairRetryStore.readEvents(idFail)).rejects.toThrow(/ENOSPC/);
    expect((await repairRetryStore.readEvents(idFail)).map((e) => e.seq)).toEqual([0]);
    await repairRetryStore.close();
  });
});
