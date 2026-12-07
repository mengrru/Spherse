import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
});
