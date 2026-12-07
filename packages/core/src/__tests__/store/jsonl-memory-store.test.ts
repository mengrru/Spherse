import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FsPort } from "../../store/fs-port.js";
import { NodeFsPort } from "../../node/node-fs-port.js";
import { JsonlMemoryStore } from "../../store/jsonl-memory-store.js";

describe("JsonlMemoryStore invariants", () => {
  let tmpDir: string;
  let fsPort: NodeFsPort;
  const relAgentDir = ".spherse/agents/writer-a1b2c3";

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsonl-memory-test-"));
    fsPort = new NodeFsPort(tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("preserves same-millisecond save->update->delete ordering across reload and insertion order in list()", async () => {
    const store = new JsonlMemoryStore(fsPort, relAgentDir);
    const a = await store.save("first entry", ["tag-a"]);
    const b = await store.save("second entry", ["tag-b"]);

    const listed = await store.list();
    expect(listed.map((e) => e.id)).toEqual([b.id, a.id]);

    const updatedA = await store.update(a.id, { content: "first updated", tags: ["tag-a2"] });
    expect(updatedA.updatedAt).toBeGreaterThan(a.updatedAt);
    await store.deleteEntry(b.id);
    await store.close();

    const reopened = new JsonlMemoryStore(fsPort, relAgentDir);
    expect(await reopened.count()).toBe(1);
    const reloaded = await reopened.list();
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0].id).toBe(a.id);
    expect(reloaded[0].content).toBe("first updated");
    expect(reloaded[0].tags).toEqual(["tag-a2"]);
    await reopened.close();
  });

  it("compacts entries.jsonl once thresholds are exceeded while keeping recent tombstones", async () => {
    const store = new JsonlMemoryStore(fsPort, relAgentDir, {
      compactMinLines: 6,
      compactMinBytes: 100,
    });
    const kept = await store.save("keep me", ["core"]);
    const deleted = await store.save("delete me", ["temp"]);
    for (let i = 0; i < 6; i += 1) {
      await store.update(kept.id, { content: `keep me revision ${i}` });
    }
    await store.deleteEntry(deleted.id);
    await store.close();

    const entriesPath = path.join(tmpDir, relAgentDir, "memory", "entries.jsonl");
    const lines = fs.readFileSync(entriesPath, "utf-8").trim().split("\n");
    expect(lines.length).toBe(2);
    expect(lines.some((line) => line.includes('"op":"upsert"') && line.includes(kept.id))).toBe(true);
    expect(lines.some((line) => line.includes('"op":"delete"') && line.includes(deleted.id))).toBe(true);

    const reopened = new JsonlMemoryStore(fsPort, relAgentDir);
    expect(await reopened.count()).toBe(1);
    expect((await reopened.list())[0].content).toBe("keep me revision 5");
    await reopened.close();
  });

  it("repairs torn trailing lines and skips blank lines cleanly", async () => {
    const store = new JsonlMemoryStore(fsPort, relAgentDir);
    const entry = await store.save("durable fact");
    await store.close();

    const entriesPath = path.join(tmpDir, relAgentDir, "memory", "entries.jsonl");
    fs.appendFileSync(entriesPath, '\n{"v":1,"op":"upsert","opId":"torn');

    const reopened = new JsonlMemoryStore(fsPort, relAgentDir);
    expect(await reopened.count()).toBe(1);
    expect((await reopened.list())[0].id).toBe(entry.id);
    const second = await reopened.save("after repair");
    expect(await reopened.count()).toBe(2);
    expect((await reopened.list()).map((e) => e.id)).toContain(second.id);
    await reopened.close();
  });

  it("does not match JSON syntax characters in tags during search", async () => {
    const store = new JsonlMemoryStore(fsPort, relAgentDir);
    await store.save("plain text", ["alpha", "beta"]);
    expect(await store.search('["alpha"]')).toEqual([]);
    expect((await store.search("alpha beta")).length).toBe(1);
    await store.close();
  });

  it("keeps save succeeding and warns when compaction write fails", async () => {
    const warn = vi.fn();
    const flakyFs: FsPort = Object.create(fsPort) as FsPort;
    flakyFs.writeFile = async (relPath, content) => {
      if (relPath.endsWith(".spmem.tmp")) {
        throw new Error("ENOSPC: compaction write failed");
      }
      return fsPort.writeFile(relPath, content);
    };

    const store = new JsonlMemoryStore(flakyFs, relAgentDir, {
      compactMinLines: 2,
      compactMinBytes: 50,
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
    const entry = await store.save("first value");
    await store.update(entry.id, { content: "second value" });
    await store.update(entry.id, { content: "third value" });
    await store.update(entry.id, { content: "fourth value" });
    const fifth = await store.update(entry.id, { content: "fifth value" });
    expect(fifth.content).toBe("fifth value");
    expect(warn).toHaveBeenCalled();
    await store.close();

    const reopened = new JsonlMemoryStore(fsPort, relAgentDir);
    expect((await reopened.list())[0].content).toBe("fifth value");
    await reopened.close();
  });

  it("throws without polluting in-memory state when encountering an unsupported op version", async () => {
    const entriesDir = path.join(tmpDir, relAgentDir, "memory");
    fs.mkdirSync(entriesDir, { recursive: true });
    const entriesPath = path.join(entriesDir, "entries.jsonl");
    const validOp = JSON.stringify({
      v: 1,
      op: "upsert",
      opId: "op-1",
      id: "m1",
      time: 100,
      content: "valid entry",
      tags: [],
      kind: "fact",
      source: null,
      createdAt: 100,
      updatedAt: 100,
    });
    const futureOp = JSON.stringify({
      v: 99,
      op: "upsert",
      opId: "op-2",
      id: "m2",
      time: 200,
      content: "future entry",
      tags: [],
      kind: "fact",
      source: null,
      createdAt: 200,
      updatedAt: 200,
    });
    fs.writeFileSync(entriesPath, `${validOp}\n${futureOp}\n`, "utf-8");

    const store = new JsonlMemoryStore(fsPort, relAgentDir);
    await expect(store.list()).rejects.toThrow(/version=99/);

    fs.writeFileSync(entriesPath, `${validOp}\n`, "utf-8");
    const entries = await store.list();
    expect(entries).toHaveLength(1);
    expect(entries[0].id).toBe("m1");
    await store.close();
  });

  it("propagates readFile error without unlinking entries.jsonl when backup rename also fails", async () => {
    const entriesDir = path.join(tmpDir, relAgentDir, "memory");
    fs.mkdirSync(entriesDir, { recursive: true });
    const entriesPath = path.join(entriesDir, "entries.jsonl");
    fs.writeFileSync(entriesPath, "important data\n", "utf-8");

    const errorSpy = vi.fn();
    const unlinkSpy = vi.fn();
    const brokenFs: FsPort = Object.create(fsPort) as FsPort;
    brokenFs.readFile = async () => {
      throw new Error("EIO: transient read error");
    };
    brokenFs.rename = async () => {
      throw new Error("EROFS: cannot rename");
    };
    brokenFs.unlink = async (relPath) => {
      unlinkSpy(relPath);
      return fsPort.unlink(relPath);
    };

    const store = new JsonlMemoryStore(brokenFs, relAgentDir, {
      logger: {
        level: "error",
        info: vi.fn(),
        warn: vi.fn(),
        error: errorSpy,
        debug: vi.fn(),
        trace: vi.fn(),
        fatal: vi.fn(),
        child: () => ({} as never),
      },
    });
    await expect(store.list()).rejects.toThrow(/EIO: transient read error/);
    expect(unlinkSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalled();
    expect(fs.readFileSync(entriesPath, "utf-8")).toBe("important data\n");
    await store.close();
  });

  it("reads CRLF entries.jsonl and normalizes to LF on torn-line repair", async () => {
    const store = new JsonlMemoryStore(fsPort, relAgentDir);
    const saved = await store.save("crlf fact", ["win"]);
    await store.close();

    const entriesPath = path.join(tmpDir, relAgentDir, "memory", "entries.jsonl");
    const rawLine = fs.readFileSync(entriesPath, "utf-8").trim();
    fs.writeFileSync(entriesPath, `${rawLine}\r\n\r\n{"v":1,"op":"torn`, "utf-8");

    const reopened = new JsonlMemoryStore(fsPort, relAgentDir);
    expect((await reopened.list()).map((e) => e.id)).toEqual([saved.id]);
    expect(fs.readFileSync(entriesPath, "utf-8")).toBe(`${rawLine}\n`);
    await reopened.close();
  });
});
