import { describe, expect, it } from "vitest";
import { SpaceSyncEngine, type SyncReloadHooks } from "../index.js";
import {
  FakeCloudSyncServer,
  MemoryFsPort,
  MemorySyncStateStore,
  SimplePathMutex,
} from "../testing/index.js";

function createTestDevice(
  server: FakeCloudSyncServer,
  options: {
    localProjectId: string;
    atomicRename?: boolean;
    maxFileBytes?: number;
    now?: () => number;
  },
) {
  let clock = 1_700_000_000_000;
  const now = options.now ?? (() => {
    clock += 10;
    return clock;
  });
  const fsPort = new MemoryFsPort({ atomicRename: options.atomicRename ?? false, now });
  const mutex = new SimplePathMutex();
  const stateStore = new MemorySyncStateStore();
  const reloadCalls = {
    projectConfigs: [] as string[],
    agentsReconciled: 0,
    memoryReloaded: [] as string[],
    pulledBatches: [] as string[][],
  };

  const reloadHooks: SyncReloadHooks = {
    getLocalProjectId: () => options.localProjectId,
    getProjectName: () => "Test Space",
    applySyncedProjectConfig: async (yaml) => {
      reloadCalls.projectConfigs.push(yaml);
      await fsPort.writeFile(".spherse/project.yaml", yaml);
    },
    reconcileAgents: async () => {
      reloadCalls.agentsReconciled += 1;
    },
    reloadAgentMemory: async (slug) => {
      reloadCalls.memoryReloaded.push(slug);
    },
    onPulledPaths: (paths) => {
      reloadCalls.pulledBatches.push([...paths]);
    },
  };

  const engine = new SpaceSyncEngine({
    fsPort,
    fileWriteMutex: mutex,
    stateStore,
    cloudClient: server.createClient(),
    reloadHooks,
    maxFileBytes: options.maxFileBytes,
    now,
  });

  return { fsPort, mutex, stateStore, engine, reloadCalls };
}

describe("SpaceSyncEngine deterministic & stress scenarios", () => {
  it("syncs two devices bidirectionally, preserves local project.yaml id, and triggers hot-reload hooks", async () => {
    const server = new FakeCloudSyncServer({ pageSize: 2 });
    const devA = createTestDevice(server, { localProjectId: "localA01", atomicRename: true });
    const devB = createTestDevice(server, { localProjectId: "localB02", atomicRename: false });

    await devA.fsPort.writeFile(".spherse/project.yaml", "id: localA01\nname: Story World\ncreated: 1\n");
    await devA.fsPort.writeFile("notes/chapter1.md", "Once upon a time");
    await devA.fsPort.writeFile(".spherse/agents/writer-1/profile.md", "---\nid: a1\nname: Writer\n---\nHello");
    await devA.fsPort.writeFile(".spherse/agents/writer-1/mcp.json", '{"servers":[{"id":"secret"}]}');
    await devA.fsPort.writeFile(".spherse/agents/writer-1/sessions/s1/00000000.jsonl", '{"seq":0}\n');
    await devA.fsPort.writeFile(".spherse/plugins/evil/index.js", "console.log('nope')");
    devA.fsPort.addSymlink("escape-link.md");

    const bindA = await devA.engine.bindNewSpace("Story World");
    expect(bindA.pushed.sort()).toEqual([
      ".spherse/agents/writer-1/profile.md",
      ".spherse/project.yaml",
      "notes/chapter1.md",
    ]);

    const spaceId = devA.engine.getStatus().cloudSpaceId!;
    await devB.fsPort.writeFile(".spherse/project.yaml", "id: localB02\nname: Old Local\ncreated: 1\n");
    const bindB = await devB.engine.bindExistingSpace(spaceId);
    expect(bindB.pulled).toContain("notes/chapter1.md");
    expect(bindB.pulled).toContain(".spherse/agents/writer-1/profile.md");
    expect(devB.reloadCalls.agentsReconciled).toBe(1);

    const bYaml = await devB.fsPort.readFile(".spherse/project.yaml");
    expect(bYaml).toContain("id: localB02");
    expect(bYaml).toContain("name: Story World");
    expect(await devB.fsPort.stat(".spherse/agents/writer-1/mcp.json")).toBeNull();
    expect(await devB.fsPort.stat(".spherse/agents/writer-1/sessions/s1/00000000.jsonl")).toBeNull();
    expect(await devB.fsPort.stat(".spherse/plugins/evil/index.js")).toBeNull();
  });

  it("handles offline conflicts with 4A copies, _sync-conflicts for .spherse, and one-click resolution", async () => {
    const server = new FakeCloudSyncServer();
    const devA = createTestDevice(server, { localProjectId: "idA" });
    const devB = createTestDevice(server, { localProjectId: "idB" });

    await devA.fsPort.writeFile("notes/draft.md", "v1");
    await devA.fsPort.writeFile(".spherse/agents/a1/profile.md", "---\nid: a1\nname: V1\n---\n");
    await devA.engine.bindNewSpace("Conflict Test");
    const spaceId = devA.engine.getStatus().cloudSpaceId!;
    await devB.engine.bindExistingSpace(spaceId);

    await devA.fsPort.writeFile("notes/draft.md", "v2-from-A");
    await devA.fsPort.writeFile(".spherse/agents/a1/profile.md", "---\nid: a1\nname: V2-A\n---\n");
    await devA.engine.syncNow();

    await devB.fsPort.writeFile("notes/draft.md", "v2-from-B");
    await devB.fsPort.writeFile(".spherse/agents/a1/profile.md", "---\nid: a1\nname: V2-B\n---\n");
    const resB = await devB.engine.syncNow();

    expect(resB.conflicts).toHaveLength(2);
    const userConflict = resB.conflicts.find((c) => c.canonicalPath === "notes/draft.md")!;
    const metaConflict = resB.conflicts.find(
      (c) => c.canonicalPath === ".spherse/agents/a1/profile.md",
    )!;
    expect(userConflict.conflictPath).toMatch(/^notes\/draft\.conflict-.*\.md$/);
    expect(metaConflict.conflictPath).toMatch(/^_sync-conflicts\/.*\/agents\/a1\/profile\.md$/);

    expect(await devB.fsPort.readFile("notes/draft.md")).toBe("v2-from-A");
    expect(await devB.fsPort.readFile(userConflict.conflictPath)).toBe("v2-from-B");

    await devA.engine.syncNow();
    expect(await devA.fsPort.readFile(userConflict.conflictPath)).toBe("v2-from-B");

    await devB.engine.resolveConflict("notes/draft.md", "keep-local");
    expect(await devB.fsPort.readFile("notes/draft.md")).toBe("v2-from-B");
    expect(await devB.fsPort.stat(userConflict.conflictPath)).toBeNull();

    await devA.engine.syncNow();
    expect(await devA.fsPort.readFile("notes/draft.md")).toBe("v2-from-B");
    expect(await devA.fsPort.stat(userConflict.conflictPath)).toBeNull();

    await devB.engine.resolveConflict(".spherse/agents/a1/profile.md", "keep-remote");
    expect(await devB.fsPort.readFile(".spherse/agents/a1/profile.md")).toContain("V2-A");
    expect(devB.engine.getStatus().pendingConflicts).toHaveLength(0);
  });

  it("auto-merges concurrent memory/entries.jsonl edits with zero conflict copies", async () => {
    const server = new FakeCloudSyncServer();
    const devA = createTestDevice(server, { localProjectId: "idA" });
    const devB = createTestDevice(server, { localProjectId: "idB" });

    const entry = (id: string, opId: string, content: string, time: number) =>
      JSON.stringify({
        v: 1,
        op: "upsert",
        opId,
        id,
        time,
        content,
        tags: [],
        kind: "fact",
        source: null,
        createdAt: time,
        updatedAt: time,
      });

    const p = ".spherse/agents/helper-1/memory/entries.jsonl";
    await devA.fsPort.writeFile(p, `${entry("m1", "op1", "fact 1", 100)}\n`);
    await devA.engine.bindNewSpace("Memory Sync");
    await devB.engine.bindExistingSpace(devA.engine.getStatus().cloudSpaceId!);

    await devA.fsPort.appendFile(p, `${entry("m2", "op2", "fact from A", 200)}\n`);
    await devA.engine.syncNow();

    await devB.fsPort.appendFile(p, `${entry("m3", "op3", "fact from B", 250)}\n`);
    const resB = await devB.engine.syncNow();
    expect(resB.conflicts).toHaveLength(0);
    expect(resB.merged).toEqual([p]);
    expect(devB.reloadCalls.memoryReloaded).toEqual(["helper-1", "helper-1"]);

    await devA.engine.syncNow();
    expect(await devA.fsPort.readFile(p)).toBe(await devB.fsPort.readFile(p));
    expect(await devA.fsPort.readFile(p)).toContain("fact from A");
    expect(await devA.fsPort.readFile(p)).toContain("fact from B");
  });

  it("recovers from mid-pull crash (0-byte torn write) via inProgressPulls without overwriting cloud", async () => {
    const server = new FakeCloudSyncServer();
    const devA = createTestDevice(server, { localProjectId: "idA" });
    const devB = createTestDevice(server, { localProjectId: "idB", atomicRename: false });

    await devA.fsPort.writeFile("important.md", "precious remote data");
    await devA.engine.bindNewSpace("Crash Test");
    const spaceId = devA.engine.getStatus().cloudSpaceId!;
    await devB.engine.bindExistingSpace(spaceId);

    await devA.fsPort.writeFile("important.md", "precious v2 remote data");
    await devA.engine.syncNow();

    let crashedOnce = false;
    devB.fsPort.setWriteHook(async (relPath) => {
      if (relPath === "important.md" && !crashedOnce) {
        crashedOnce = true;
        devB.fsPort.setWriteHook(null);
        await devB.fsPort.writeFile("important.md", "");
        throw new Error("Simulated iOS Safari pagehide hard kill");
      }
    });

    await expect(devB.engine.syncNow()).rejects.toThrow(/pagehide/);
    expect(await devB.fsPort.readFile("important.md")).toBe("");
    expect(devB.stateStore.peek()?.inProgressPulls["important.md"]).toBeTruthy();

    const recoveredEngine = new SpaceSyncEngine({
      fsPort: devB.fsPort,
      fileWriteMutex: devB.mutex,
      stateStore: devB.stateStore,
      cloudClient: server.createClient(),
      reloadHooks: {
        getLocalProjectId: () => "idB",
        getProjectName: () => "Crash Test",
      },
    });
    const res = await recoveredEngine.syncNow();
    expect(res.pulled).toContain("important.md");
    expect(res.pushed).not.toContain("important.md");
    expect(await devB.fsPort.readFile("important.md")).toBe("precious v2 remote data");
  });

  it("handles lost commit response, echo suppression, oversized skip, resetRequired, and deleted space safely", async () => {
    const server = new FakeCloudSyncServer();
    const devA = createTestDevice(server, { localProjectId: "idA", maxFileBytes: 32 });
    const devB = createTestDevice(server, { localProjectId: "idB", maxFileBytes: 32 });

    await devA.fsPort.writeFile("small.md", "ok");
    await devA.fsPort.writeFile("huge.bin", "x".repeat(64));
    const initA = await devA.engine.bindNewSpace("Edge Cases");
    expect(initA.skippedOversized).toEqual([{ path: "huge.bin", sizeBytes: 64 }]);
    expect(initA.pushed).toEqual(["small.md"]);

    const spaceId = devA.engine.getStatus().cloudSpaceId!;
    await devB.engine.bindExistingSpace(spaceId);

    const watchEvents: Array<{ relPath: string; kind: "add" | "change" | "unlink" }> = [];
    devB.fsPort.watch("", (ev) => watchEvents.push(ev));

    await devA.fsPort.writeFile("small.md", "updated-v2");
    server.setFailNextCommitAfterApply(true);
    await expect(devA.engine.syncNow()).rejects.toThrow(/lost commit response/);

    const retryA = await devA.engine.syncNow();
    expect(retryA.conflicts).toHaveLength(0);
    expect(retryA.pushed).toHaveLength(0);

    watchEvents.length = 0;
    await devB.engine.syncNow();
    for (const ev of watchEvents) {
      expect(await devB.engine.shouldTriggerSyncForFsEvent(ev)).toBe(false);
    }

    await devA.fsPort.unlink("small.md");
    await devA.engine.syncNow();
    server.setMinIncrementalRevision(spaceId, 3);
    const resetB = await devB.engine.syncNow();
    expect(resetB.deletedLocal).toContain("small.md");

    await devB.fsPort.writeFile("keep-local.md", "must survive");
    await devA.engine.deleteCloudSpaceAndUnbind();
    await expect(devB.engine.syncNow()).rejects.toThrow(/Space not found/);
    expect(devB.engine.getStatus().phase).toBe("paused_deleted");
    expect(await devB.fsPort.readFile("keep-local.md")).toBe("must survive");
  });

  it("converges cleanly across 30 randomized multi-device operations with zero silent data loss", async () => {
    const server = new FakeCloudSyncServer({ pageSize: 3 });
    const devA = createTestDevice(server, { localProjectId: "fuzzA", atomicRename: true });
    const devB = createTestDevice(server, { localProjectId: "fuzzB", atomicRename: false });

    await devA.fsPort.writeFile("seed.md", "seed-0");
    await devA.engine.bindNewSpace("Fuzz World");
    await devB.engine.bindExistingSpace(devA.engine.getStatus().cloudSpaceId!);

    let seed = 42;
    const nextRand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    const filePool = ["a.md", "b.md", "dir/c.md", "dir/d.data.json", "empty.txt"];
    const writtenMarkers = new Set<string>();

    for (let step = 0; step < 30; step += 1) {
      const target = nextRand() < 0.5 ? devA : devB;
      const opRoll = nextRand();
      const file = filePool[Math.floor(nextRand() * filePool.length)];

      if (opRoll < 0.45) {
        const content = file === "empty.txt" ? "" : `marker-${step}-${target === devA ? "A" : "B"}`;
        await target.fsPort.writeFile(file, content);
        if (content) writtenMarkers.add(content);
      } else if (opRoll < 0.65) {
        await target.fsPort.unlink(file);
      } else {
        await target.engine.syncNow();
      }
    }

    await devA.engine.syncNow();
    await devB.engine.syncNow();
    await devA.engine.syncNow();

    expect(devA.fsPort.snapshotFiles()).toEqual(devB.fsPort.snapshotFiles());
    expect(devA.engine.getStatus().lastSyncedRevision).toBe(
      devB.engine.getStatus().lastSyncedRevision,
    );
  });
});
