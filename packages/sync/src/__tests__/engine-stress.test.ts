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
    const latestPerFile = new Map<string, string | null>();

    for (let step = 0; step < 30; step += 1) {
      const target = nextRand() < 0.5 ? devA : devB;
      const opRoll = nextRand();
      const file = filePool[Math.floor(nextRand() * filePool.length)];

      if (opRoll < 0.45) {
        const content = file === "empty.txt" ? "" : `marker-${step}-${target === devA ? "A" : "B"}`;
        await target.fsPort.writeFile(file, content);
        latestPerFile.set(file, content);
      } else if (opRoll < 0.65) {
        await target.fsPort.unlink(file);
        latestPerFile.set(file, null);
      } else {
        await target.engine.syncNow();
      }
    }

    await devA.engine.syncNow();
    await devB.engine.syncNow();
    await devA.engine.syncNow();

    const snapA = devA.fsPort.snapshotFiles();
    const snapB = devB.fsPort.snapshotFiles();
    expect(snapA).toEqual(snapB);
    expect(devA.engine.getStatus().lastSyncedRevision).toBe(
      devB.engine.getStatus().lastSyncedRevision,
    );
    const allContents = new Set(Object.values(snapA));
    for (const [, latest] of latestPerFile) {
      if (latest) {
        expect(allContents.has(latest)).toBe(true);
      }
    }
  });

  it("protects concurrent local edits during blob download via TOCTOU (existing and newly created files)", async () => {
    const server = new FakeCloudSyncServer();
    const devA = createTestDevice(server, { localProjectId: "idA" });
    const devB = createTestDevice(server, { localProjectId: "idB" });

    await devA.fsPort.writeFile("existing.md", "v1");
    await devA.engine.bindNewSpace("TOCTOU Test");
    const spaceId = devA.engine.getStatus().cloudSpaceId!;
    await devB.engine.bindExistingSpace(spaceId);

    await devA.fsPort.writeFile("existing.md", "v2-remote");
    await devA.fsPort.writeFile("brand-new.md", "remote-new");
    await devA.engine.syncNow();

    const rawClient = server.createClient();
    let injected = false;
    const interceptClient = {
      ...rawClient,
      downloadBlob: async (url: string, sha: string, sig?: AbortSignal) => {
        const bytes = await rawClient.downloadBlob(url, sha, sig);
        if (!injected) {
          injected = true;
          await devB.fsPort.writeFile("existing.md", "concurrent-local-edit");
          await devB.fsPort.writeFile("brand-new.md", "concurrent-local-new");
        }
        return bytes;
      },
    };
    const engineB = new SpaceSyncEngine({
      fsPort: devB.fsPort,
      fileWriteMutex: devB.mutex,
      stateStore: devB.stateStore,
      cloudClient: interceptClient,
      reloadHooks: {
        getLocalProjectId: () => "idB",
        getProjectName: () => "TOCTOU Test",
      },
    });

    const res = await engineB.syncNow();
    expect(res.conflicts.map((c) => c.canonicalPath).sort()).toEqual([
      "brand-new.md",
      "existing.md",
    ]);
    expect(await devB.fsPort.readFile("existing.md")).toBe("v2-remote");
    expect(await devB.fsPort.readFile("brand-new.md")).toBe("remote-new");
    const existingConflict = res.conflicts.find((c) => c.canonicalPath === "existing.md")!;
    const newConflict = res.conflicts.find((c) => c.canonicalPath === "brand-new.md")!;
    expect(await devB.fsPort.readFile(existingConflict.conflictPath)).toBe("concurrent-local-edit");
    expect(await devB.fsPort.readFile(newConflict.conflictPath)).toBe("concurrent-local-new");
  });

  it("never deletes cloud files when local file grows oversized or local project.yaml is malformed", async () => {
    const server = new FakeCloudSyncServer();
    const devA = createTestDevice(server, { localProjectId: "idA", maxFileBytes: 32 });
    const devB = createTestDevice(server, { localProjectId: "idB", maxFileBytes: 32 });

    await devA.fsPort.writeFile(".spherse/project.yaml", "id: idA\nname: Safe\ncreated: 1\n");
    await devA.fsPort.writeFile("doc.txt", "small");
    await devA.engine.bindNewSpace("Safe");
    const spaceId = devA.engine.getStatus().cloudSpaceId!;
    await devB.engine.bindExistingSpace(spaceId);

    await devA.fsPort.writeFile("doc.txt", "x".repeat(64));
    await devA.fsPort.writeFile(".spherse/project.yaml", ":::broken:::\n\t[");
    const resA = await devA.engine.syncNow();
    expect(resA.deletedRemote).toEqual([]);
    expect(resA.skippedOversized).toEqual([{ path: "doc.txt", sizeBytes: 64 }]);

    await devB.engine.syncNow();
    expect(await devB.fsPort.readFile("doc.txt")).toBe("small");
    expect(await devB.fsPort.readFile(".spherse/project.yaml")).toContain("name: Safe");
  });

  it("pushes merged entries.jsonl after failed commit even when clock advances past racy-clean window", async () => {
    const server = new FakeCloudSyncServer();
    let clock = 1_700_000_000_000;
    const devA = createTestDevice(server, { localProjectId: "idA" });
    const devB = createTestDevice(server, { localProjectId: "idB", now: () => clock });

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

    const p = ".spherse/agents/a1/memory/entries.jsonl";
    await devA.fsPort.writeFile(p, `${entry("m1", "op1", "base", 100)}\n`);
    await devA.engine.bindNewSpace("Merge Retry");
    await devB.engine.bindExistingSpace(devA.engine.getStatus().cloudSpaceId!);

    await devA.fsPort.appendFile(p, `${entry("m2", "op2", "from-A", 200)}\n`);
    await devA.engine.syncNow();

    await devB.fsPort.appendFile(p, `${entry("m3", "op3", "from-B", 250)}\n`);
    server.setFailNextCommitAfterApply(false);
    const failingClient = server.createClient();
    const origCommit = failingClient.commit.bind(failingClient);
    let failOnce = true;
    failingClient.commit = async (sid, req, sig) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("transient push error");
      }
      return origCommit(sid, req, sig);
    };
    const engineB = new SpaceSyncEngine({
      fsPort: devB.fsPort,
      fileWriteMutex: devB.mutex,
      stateStore: devB.stateStore,
      cloudClient: failingClient,
      reloadHooks: {
        getLocalProjectId: () => "idB",
        getProjectName: () => "Merge Retry",
      },
      now: () => clock,
    });

    await expect(engineB.syncNow()).rejects.toThrow(/transient push error/);
    clock += 10_000;
    const retryRes = await engineB.syncNow();
    expect(retryRes.pushed).toContain(p);

    await devA.engine.syncNow();
    expect(await devA.fsPort.readFile(p)).toContain("from-B");
  });

  it("preserves local project.yaml when remote project.yaml is malformed during conflict", async () => {
    const server = new FakeCloudSyncServer();
    const devA = createTestDevice(server, { localProjectId: "idA" });
    const devB = createTestDevice(server, { localProjectId: "idB" });

    await devA.fsPort.writeFile(".spherse/project.yaml", "id: idA\nname: Base\ncreated: 1\n");
    await devA.engine.bindNewSpace("Base");
    const spaceId = devA.engine.getStatus().cloudSpaceId!;
    await devB.engine.bindExistingSpace(spaceId);

    const rawClient = server.createClient();
    const badBytes = new TextEncoder().encode("- not-a-mapping\n");
    const presign = await rawClient.presignUpload(spaceId, [
      { sha256: await import("../hash.js").then((m) => m.sha256Hex(badBytes)), sizeBytes: badBytes.byteLength },
    ]);
    const badSha = presign.results[0].sha256;
    if (presign.results[0].status === "upload") {
      await rawClient.uploadBlob(presign.results[0].uploadUrl, presign.results[0].headers, badBytes);
    }
    await rawClient.commit(spaceId, {
      baseRevision: devA.engine.getStatus().lastSyncedRevision,
      idempotencyKey: "bad-yaml-commit",
      deviceId: "rogue",
      ops: [{ op: "upsert", path: ".spherse/project.yaml", sha256: badSha, sizeBytes: badBytes.byteLength }],
    });

    await devB.fsPort.writeFile(".spherse/project.yaml", "id: idB\nname: Valid Local\ncreated: 1\n");
    const resB = await devB.engine.syncNow();
    expect(resB.conflicts.some((c) => c.canonicalPath === ".spherse/project.yaml")).toBe(true);
    expect(await devB.fsPort.readFile(".spherse/project.yaml")).toContain("Valid Local");
  });

  it("skips pull writes on symlink paths, handles dir-to-file swaps, triggers reload on keep-local, and restarts on mid-pagination reset", async () => {
    const server = new FakeCloudSyncServer({ pageSize: 1 });
    const devA = createTestDevice(server, { localProjectId: "idA" });
    const devB = createTestDevice(server, { localProjectId: "idB" });

    await devA.fsPort.writeFile("dirswap/child.md", "child");
    await devA.fsPort.writeFile("safe.md", "v1");
    await devA.fsPort.writeFile("symlink-target.md", "remote-data");
    await devA.fsPort.writeFile(".spherse/agents/a1/profile.md", "---\nid: a1\nname: Base\n---\n");
    await devA.engine.bindNewSpace("Advanced");
    const spaceId = devA.engine.getStatus().cloudSpaceId!;

    devB.fsPort.addSymlink("symlink-target.md");
    await devB.engine.bindExistingSpace(spaceId);
    expect(await devB.fsPort.stat("symlink-target.md")).toBeNull();

    await devA.fsPort.unlink("dirswap/child.md");
    await devA.fsPort.rm("dirswap", { recursive: true });
    await devA.fsPort.writeFile("dirswap", "now-a-file");
    await devA.engine.syncNow();

    await devB.engine.syncNow();
    expect(await devB.fsPort.readFile("dirswap")).toBe("now-a-file");

    await devA.fsPort.writeFile(".spherse/agents/a1/profile.md", "---\nid: a1\nname: Remote\n---\n");
    await devA.engine.syncNow();
    await devB.fsPort.writeFile(".spherse/agents/a1/profile.md", "---\nid: a1\nname: Local\n---\n");
    await devB.engine.syncNow();
    const beforeReconcile = devB.reloadCalls.agentsReconciled;
    await devB.engine.resolveConflict(".spherse/agents/a1/profile.md", "keep-local");
    expect(devB.reloadCalls.agentsReconciled).toBeGreaterThan(beforeReconcile);

    await devA.fsPort.writeFile("p1.md", "1");
    await devA.fsPort.writeFile("p2.md", "2");
    await devA.engine.syncNow();
    const baseClient = server.createClient();
    let getChangesCount = 0;
    const midResetClient = {
      ...baseClient,
      getChanges: async (sid: string, params: { since: number; limit?: number; cursor?: string }, sig?: AbortSignal) => {
        getChangesCount += 1;
        if (getChangesCount === 2 && params.cursor) {
          server.setMinIncrementalRevision(sid, 999);
        }
        return baseClient.getChanges(sid, params, sig);
      },
    };
    const resetEngine = new SpaceSyncEngine({
      fsPort: devB.fsPort,
      fileWriteMutex: devB.mutex,
      stateStore: devB.stateStore,
      cloudClient: midResetClient,
      reloadHooks: { getLocalProjectId: () => "idB", getProjectName: () => "Advanced" },
    });
    const resReset = await resetEngine.syncNow();
    expect(resReset.pulled).toContain("p1.md");
    expect(resReset.pulled).toContain("p2.md");
  });

  it("batches >50 unique blobs across multiple commits and retries 409 revision_conflict", async () => {
    const server = new FakeCloudSyncServer();
    const devA = createTestDevice(server, { localProjectId: "idA" });
    const devB = createTestDevice(server, { localProjectId: "idB" });

    for (let i = 0; i < 55; i += 1) {
      await devA.fsPort.writeFile(`batch/file-${String(i).padStart(2, "0")}.txt`, `payload-${i}`);
    }
    const resA = await devA.engine.bindNewSpace("Batch Test");
    expect(resA.pushed).toHaveLength(55);
    expect(resA.headRevision).toBe(2);

    const spaceId = devA.engine.getStatus().cloudSpaceId!;
    await devB.engine.bindExistingSpace(spaceId);

    await devB.fsPort.writeFile("from-b.txt", "b-data");
    const rawClient = server.createClient();
    const origCommit = rawClient.commit.bind(rawClient);
    let racedOnce = false;
    rawClient.commit = async (sid, req, sig) => {
      if (!racedOnce) {
        racedOnce = true;
        await devA.fsPort.writeFile("from-a-race.txt", "a-race");
        await devA.engine.syncNow();
      }
      return origCommit(sid, req, sig);
    };
    const raceEngineB = new SpaceSyncEngine({
      fsPort: devB.fsPort,
      fileWriteMutex: devB.mutex,
      stateStore: devB.stateStore,
      cloudClient: rawClient,
      reloadHooks: { getLocalProjectId: () => "idB", getProjectName: () => "Batch Test" },
    });
    const raceRes = await raceEngineB.syncNow();
    expect(raceRes.pushed).toContain("from-b.txt");
    expect(raceRes.pulled).toContain("from-a-race.txt");
  });
});
