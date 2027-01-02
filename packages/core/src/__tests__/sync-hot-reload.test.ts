import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NodeFsPort } from "@spherse/storage/node";
import { createAgentHost, createStoragePlugin, openProject } from "../index.js";
import { JsonlMemoryStore } from "../store/jsonl-memory-store.js";
import { FileWriteMutex } from "../utils/file-write-mutex.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "spherse-sync-hot-reload-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("core hot-reload hooks for cloud sync", () => {
  it("applies synced project.yaml preserving local id without deadlocking FileWriteMutex", async () => {
    const root = makeTempDir();
    const host = await createAgentHost();
    const handle = await openProject(host.ctx, {
      projectRoot: root,
      projectName: "Original",
      storage: createStoragePlugin({ fsPort: new NodeFsPort(root) }),
    });

    const originalId = handle.project.projectId;
    const updatedEvents: Array<{ projectId: string; name: string }> = [];
    handle.ctx.on("project/updated", (payload) => {
      updatedEvents.push(payload);
    });

    await handle.project.applySyncedConfig("name: Pulled Name\ncreated: 123\nwelcomePage:\n  path: index.html\n");

    expect(handle.project.projectId).toBe(originalId);
    expect(handle.project.getName()).toBe("Pulled Name");
    expect(handle.project.getWelcomePageSettings().path).toBe("index.html");
    expect(updatedEvents).toEqual([{ projectId: originalId, name: "Pulled Name" }]);

    await handle.project.fsPort.writeFile(
      ".spherse/project.yaml",
      "id: different-id\nname: Disk Reloaded\ncreated: 123\n",
    );
    await handle.project.reloadConfig();
    expect(handle.project.projectId).toBe(originalId);
    expect(handle.project.getName()).toBe("Disk Reloaded");
    expect(updatedEvents).toHaveLength(2);

    await handle.fiber.dispose();
    await host.dispose();
  });

  it("drains active state and updates dirName when an agent relocates across slugs", async () => {
    const root = makeTempDir();
    const fsPort = new NodeFsPort(root);
    const host = await createAgentHost();
    const handle = await openProject(host.ctx, {
      projectRoot: root,
      projectName: "Agent Relocate",
      storage: createStoragePlugin({ fsPort }),
    });

    await fsPort.mkdirp(".spherse/agents/slug-a");
    await fsPort.writeFile(
      ".spherse/agents/slug-a/profile.md",
      "---\nid: agent-move\nname: Mover\ncreatedAt: 100\n---\nPrompt",
    );
    await handle.agents.reconcileFromDisk();
    expect(handle.agents.getProfile("agent-move")?.slug).toBe("slug-a");

    const drained: string[] = [];
    handle.agents.beforeDelete((id) => {
      drained.push(id);
    });

    await fsPort.unlink(".spherse/agents/slug-a/profile.md");
    await fsPort.mkdirp(".spherse/agents/slug-b");
    await fsPort.writeFile(
      ".spherse/agents/slug-b/profile.md",
      "---\nid: agent-move\nname: Mover\ncreatedAt: 100\n---\nPrompt",
    );
    const res = await handle.agents.reconcileFromDisk();
    expect(res.updated).toEqual(["agent-move"]);
    expect(drained).toEqual(["agent-move"]);
    expect(handle.agents.getProfile("agent-move")?.slug).toBe("slug-b");

    await handle.fiber.dispose();
    await host.dispose();
  });

  it("reconciles added, updated, and deleted agents from disk while preserving local sessions and clearing memory retiring set", async () => {
    const root = makeTempDir();
    const fsPort = new NodeFsPort(root);
    const host = await createAgentHost();
    const handle = await openProject(host.ctx, {
      projectRoot: root,
      projectName: "Agent Reconcile",
      storage: createStoragePlugin({ fsPort }),
    });

    const events: string[] = [];
    handle.ctx.on("agent/created", (p) => events.push(`created:${p.id}`));
    handle.ctx.on("agent/updated", (p) => events.push(`updated:${p.id}:${p.name}`));
    handle.ctx.on("agent/delete-completed", (id) => events.push(`deleted:${id}`));

    await fsPort.mkdirp(".spherse/agents/remote-1/sessions/s1");
    await fsPort.writeFile(
      ".spherse/agents/remote-1/profile.md",
      "---\nid: agent-remote-1\nname: Remote One\ncreatedAt: 100\nmemory:\n  enabled: true\n---\nPrompt 1",
    );
    await fsPort.writeFile(".spherse/agents/remote-1/sessions/s1/meta.json", '{"id":"s1"}');

    const r1 = await handle.agents.reconcileFromDisk();
    expect(r1.added).toEqual(["agent-remote-1"]);
    expect(handle.agents.getProfile("agent-remote-1")?.name).toBe("Remote One");

    await fsPort.writeFile(
      ".spherse/agents/remote-1/profile.md",
      "---\nid: agent-remote-1\nname: Remote One Edited\ncreatedAt: 100\nmemory:\n  enabled: true\n---\nPrompt 2",
    );
    const r2 = await handle.agents.reconcileFromDisk();
    expect(r2.updated).toEqual(["agent-remote-1"]);
    expect(handle.agents.getProfile("agent-remote-1")?.name).toBe("Remote One Edited");

    const memory = handle.ctx.get("memory");
    expect(memory).toBeDefined();
    await memory!.update("agent-remote-1", { core: "local core" });
    await fsPort.writeFile(".spherse/agents/remote-1/memory/core.md", "pulled core");
    await memory!.reloadAgent("agent-remote-1");
    expect((await memory!.get("agent-remote-1")).core).toBe("pulled core");

    await fsPort.unlink(".spherse/agents/remote-1/profile.md");
    const r3 = await handle.agents.reconcileFromDisk();
    expect(r3.removed).toEqual(["agent-remote-1"]);
    expect(handle.agents.getProfile("agent-remote-1")).toBeNull();
    expect(await fsPort.stat(".spherse/agents/remote-1/sessions/s1/meta.json")).not.toBeNull();

    await fsPort.writeFile(
      ".spherse/agents/remote-1/profile.md",
      "---\nid: agent-remote-1\nname: Restored\ncreatedAt: 100\nmemory:\n  enabled: true\n---\nRestored",
    );
    const r4 = await handle.agents.reconcileFromDisk();
    expect(r4.added).toEqual(["agent-remote-1"]);
    expect((await memory!.get("agent-remote-1")).core).toBe("pulled core");

    expect(events).toContain("created:agent-remote-1");
    expect(events).toContain("updated:agent-remote-1:Remote One Edited");
    expect(events).toContain("deleted:agent-remote-1");

    await handle.fiber.dispose();
    await host.dispose();
  });

  it("preserves winning opId during JsonlMemoryStore compaction", async () => {
    const root = makeTempDir();
    const fsPort = new NodeFsPort(root);
    const mutex = new FileWriteMutex();
    const store = new JsonlMemoryStore(fsPort, ".spherse/agents/a1", {
      fileWriteMutex: mutex,
      compactMinLines: 2,
      compactMinBytes: 10,
    });

    const saved = await store.save("remember this fact");
    const beforeLines = (await fsPort.readFile(".spherse/agents/a1/memory/entries.jsonl"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { id: string; opId: string });
    const firstOpId = beforeLines[0].opId;

    await store.save("second fact");
    await store.save("third fact");
    await store.close();

    const afterLines = (await fsPort.readFile(".spherse/agents/a1/memory/entries.jsonl"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { id: string; opId: string });
    const compactedFirst = afterLines.find((row) => row.id === saved.id);
    expect(compactedFirst?.opId).toBe(firstOpId);
  });
});
