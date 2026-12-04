import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIBER_STATE_CODE, type Component } from "../../../cordis.js";
import { NotFoundError } from "../../../errors.js";
import { openProject } from "../../../host/open-project.js";
import { memoryPlugin } from "../../../plugins/memory/index.js";
import type { MemoryService } from "../../../plugins/memory/memory-service.js";
import type { MemoryStorePort } from "../../../store/memory-port.js";
import type { MemoryStoreFactoryContext, ProjectStorageOptions } from "../../../store/storage-port.js";
import {
  cleanupDir,
  closeProject,
  createRecordingLogger,
  createTempProject,
  makeStorage,
  openTempProject,
  pathExists,
  writeFile,
  type LogEntry,
  type OpenedProject,
} from "../../helpers.js";
import { rawService } from "../../host/sessions-helpers.js";
import { createFakeMemoryPort, memoryService } from "./memory-helpers.js";

const PROFILE_MEMORY_OFF = `---
name: Mem Agent
---

Memory-disabled agent.`;

const isOpen = (store: object): boolean => Boolean(Reflect.get(Reflect.get(store, "db"), "open"));

const tracingStorage =
  (created: MemoryStorePort[]) =>
  (root: string): ProjectStorageOptions => {
    const base = makeStorage(root);
    return {
      ...base,
      memoryStoreFactory: (ctx) => {
        const store = base.memoryStoreFactory(ctx);
        created.push(store);
        return store;
      },
    };
  };

const entryPointsOf = (service: MemoryService, agentId: string): Array<() => Promise<unknown>> => [
  () => service.get(agentId),
  () => service.update(agentId, { enabled: true }),
  () => service.update(agentId, { core: "x" }),
  () => service.listEntries(agentId),
  () => service.listEntries(agentId, "q"),
  () => service.updateEntry(agentId, "e1", { content: "x" }),
  () => service.deleteEntry(agentId, "e1"),
  () => service.store(agentId),
];

describe("MemoryService — agent memory", () => {
  let opened: OpenedProject | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (opened) await closeProject(opened);
    opened = undefined;
  });

  async function open(
    options: {
      storage?: (root: string) => ProjectStorageOptions;
      entries?: LogEntry[];
      plugins?: Component[];
    } = {},
  ): Promise<OpenedProject> {
    opened = await openTempProject({
      existing: true,
      plugins: options.plugins ?? [memoryPlugin],
      storage: options.storage,
      logger: options.entries ? createRecordingLogger(options.entries) : undefined,
    });
    return opened;
  }

  const agents = () => opened!.handle.agents;
  const memory = () => memoryService(opened!.handle);

  it("toggling memory enabled emits agent/updated and persists frontmatter", async () => {
    await open();
    const created = await agents().create("mem-agent", PROFILE_MEMORY_OFF);
    const events: string[] = [];
    opened!.handle.ctx.on("agent/updated", (profile) => events.push(profile.id));

    const before = await memory().get(created.id);
    expect(before).toEqual({ enabled: false, core: "", coreLimit: 4000 });

    const after = await memory().update(created.id, { enabled: true, core: "core fact" });
    expect(after.enabled).toBe(true);
    expect(after.core).toBe("core fact");

    expect(events).toEqual([created.id]);
    const profile = agents().get(created.id)!.getProfile();
    expect(profile.memory).toEqual({ enabled: true });
    expect(profile.systemPrompt).toBe("Memory-disabled agent.");
    expect(agents().getProfile(created.id)!.memory).toEqual({ enabled: true });

    await memory().update(created.id, { enabled: true });
    expect(events).toHaveLength(1);

    await expect(memory().update(created.id, { core: "x".repeat(4001) })).rejects.toThrow(/exceeds/);
  });

  it("lists, updates and deletes memory entries", async () => {
    await open();
    const created = await agents().create("mem-agent", PROFILE_MEMORY_OFF);
    const saved = (await memory().store(created.id)).save("a fact", ["tag"]);

    expect((await memory().listEntries(created.id)).map((e) => e.id)).toEqual([saved.id]);
    (await memory().store(created.id)).save("another note");

    expect((await memory().listEntries(created.id, "another")).map((e) => e.content)).toEqual(["another note"]);
    const updated = await memory().updateEntry(created.id, saved.id, { content: "edited" });
    expect(updated.content).toBe("edited");
    await memory().deleteEntry(created.id, saved.id);
    expect((await memory().listEntries(created.id)).map((e) => e.id)).not.toContain(saved.id);

    await expect(memory().get("ghost")).rejects.toThrow('Agent "ghost" not found');
    await expect(memory().listEntries("ghost")).rejects.toThrow('Agent "ghost" not found');
  });

  it("rejects an unknown agent on every entry point before creating a store", async () => {
    const contexts: MemoryStoreFactoryContext[] = [];
    await open({
      storage: (root) => {
        const base = makeStorage(root);
        return {
          ...base,
          memoryStoreFactory: (ctx) => {
            contexts.push(ctx);
            return base.memoryStoreFactory(ctx);
          },
        };
      },
    });
    const service = memory();

    const calls = [
      () => service.get("ghost"),
      () => service.update("ghost", { enabled: true }),
      () => service.update("ghost", { core: "x" }),
      () => service.listEntries("ghost"),
      () => service.listEntries("ghost", "q"),
      () => service.updateEntry("ghost", "e1", { content: "x" }),
      () => service.deleteEntry("ghost", "e1"),
      () => service.store("ghost"),
    ];
    for (const call of calls) {
      await expect(call()).rejects.toBeInstanceOf(NotFoundError);
      await expect(call()).rejects.toThrow('Agent "ghost" not found');
    }
    expect(contexts).toEqual([]);
  });

  it("creates one store per agent, lazily, with the agent dir, the project fs port and a logger wired to the project", async () => {
    const contexts: MemoryStoreFactoryContext[] = [];
    const entries: LogEntry[] = [];
    await open({
      entries,
      storage: (root) => {
        const base = makeStorage(root);
        return {
          ...base,
          memoryStoreFactory: (ctx) => {
            contexts.push(ctx);
            return base.memoryStoreFactory(ctx);
          },
        };
      },
    });
    const first = await agents().create("mem-agent", PROFILE_MEMORY_OFF);
    const second = await agents().create("other-agent", PROFILE_MEMORY_OFF.replace("Mem Agent", "Other Agent"));
    expect(contexts).toEqual([]);

    const store = await memory().store(first.id);
    const other = await memory().store(second.id);

    expect(await memory().store(first.id)).toBe(store);
    expect(other).not.toBe(store);
    expect(contexts.map((ctx) => ctx.relAgentDir)).toEqual([
      `.spherse/agents/${first.slug}`,
      `.spherse/agents/${second.slug}`,
    ]);
    expect(contexts.map((ctx) => ctx.fsPort)).toEqual([opened!.handle.project.fsPort, opened!.handle.project.fsPort]);
    contexts[0].logger.warn("fake store warning %s", "arg");
    expect(entries.filter((entry) => entry.level === "warn" && entry.text.includes("fake store warning arg"))).toHaveLength(1);
  });

  it("is one service per project, each with its own stores", async () => {
    await open();
    const mine = await memory().store((await agents().create("mem-agent", PROFILE_MEMORY_OFF)).id);
    const otherRoot = await createTempProject();
    await writeFile(otherRoot, ".spherse/project.yaml", "id: other-1\nname: Other\ncreated: 1\n");
    const other = await openProject(opened!.host.ctx, {
      projectRoot: otherRoot,
      storage: makeStorage(otherRoot),
      plugins: [memoryPlugin],
    });
    try {
      const theirs = await memoryService(other).store((await other.agents.create("mem-agent", PROFILE_MEMORY_OFF)).id);

      expect(rawService(memoryService(other))).not.toBe(rawService(memory()));
      expect(theirs).not.toBe(mine);
      expect(isOpen(mine)).toBe(true);
    } finally {
      await other.fiber.dispose();
      await cleanupDir(otherRoot);
    }
    expect(isOpen(mine)).toBe(true);
  });

  it("waits for ready before touching the store", async () => {
    const fake = createFakeMemoryPort();
    await open({ storage: (root) => ({ ...makeStorage(root), memoryStoreFactory: () => fake }) });
    const created = await agents().create("mem-agent", PROFILE_MEMORY_OFF);
    const settled: string[] = [];
    const track = (label: string, call: Promise<unknown>) =>
      call.then(
        () => settled.push(label),
        () => settled.push(label),
      );
    const service = memory();
    const calls = [
      track("list", service.listEntries(created.id)),
      track("update", service.updateEntry(created.id, "fake-1", { content: "x" })),
      track("delete", service.deleteEntry(created.id, "fake-1")),
      track("store", service.store(created.id)),
    ];
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(settled).toEqual([]);
    expect(() => fake.list()).toThrow("memory store not ready");

    fake.gate.resolve();
    await Promise.all(calls);

    expect(settled.sort()).toEqual(["delete", "list", "store", "update"]);
    expect(await service.store(created.id)).toBe(fake);
    await expect(service.updateEntry(created.id, "fake-1", { content: "x" })).rejects.toThrow(
      'memory entry "fake-1" not found',
    );
  });

  it("returns a rejected ready as the rejection of that call, without poisoning other agents", async () => {
    const broken = createFakeMemoryPort();
    const healthy = createFakeMemoryPort();
    healthy.gate.resolve();
    await open({
      storage: (root) => ({
        ...makeStorage(root),
        memoryStoreFactory: (ctx) => (ctx.relAgentDir.includes("/broken-agent") ? broken : healthy),
      }),
    });
    const failure = new Error("idb open failed");
    const service = memory();
    const [first, second] = await Promise.all([
      agents().create("broken-agent", PROFILE_MEMORY_OFF),
      agents().create("healthy-agent", PROFILE_MEMORY_OFF),
    ]);
    const opening = service.store(first.id);
    broken.gate.reject(failure);
    await expect(opening).rejects.toBe(failure);

    await expect(service.get(first.id)).rejects.toBe(failure);
    await expect(service.listEntries(first.id)).rejects.toBe(failure);
    await expect(service.updateEntry(first.id, "fake-1", { content: "x" })).rejects.toBe(failure);
    await expect(service.deleteEntry(first.id, "fake-1")).rejects.toBe(failure);
    await expect(service.store(first.id)).rejects.toBe(failure);

    expect(await service.get(second.id)).toEqual({ enabled: false, core: "", coreLimit: 4000 });
    expect(await service.listEntries(second.id)).toEqual([]);
  });

  it("closes the agent's store after its sessions drained and before agent/deleted, then drops it", async () => {
    await open();
    const created = await agents().create("mem-agent", PROFILE_MEMORY_OFF);
    const sessionId = await opened!.handle.sessions.createSession(created.id);
    const store = await memory().store(created.id);
    const order: string[] = [];
    const realClose = store.close.bind(store);
    const close = vi.spyOn(store, "close").mockImplementation(() => {
      order.push("memory store closed");
      realClose();
    });
    opened!.handle.ctx.on("session/closed", () => order.push("session closed"));
    opened!.handle.ctx.on("agent/deleted", () => {
      order.push("agent/deleted");
    });
    opened!.handle.ctx.on("agent/delete-completed", () => {
      order.push("agent/delete-completed");
    });

    await agents().delete(created.id);

    expect(order).toEqual(["session closed", "memory store closed", "agent/deleted", "agent/delete-completed"]);
    expect(isOpen(store)).toBe(false);
    expect(opened!.handle.sessions.getSession(created.id, sessionId)).toBeNull();

    await opened!.handle.fiber.dispose();

    expect(close).toHaveBeenCalledTimes(1);
  });

  it("keeps deleting the agent when closing the store fails, and logs the failure as error", async () => {
    const fake = createFakeMemoryPort();
    fake.gate.resolve();
    const entries: LogEntry[] = [];
    await open({ entries, storage: (root) => ({ ...makeStorage(root), memoryStoreFactory: () => fake }) });
    const created = await agents().create("mem-agent", PROFILE_MEMORY_OFF);
    await memory().store(created.id);
    fake.close.mockImplementation(() => {
      throw new Error("close boom");
    });
    const seen: string[] = [];
    opened!.handle.ctx.on("agent/deleted", () => {
      seen.push("agent/deleted");
    });
    opened!.handle.ctx.on("agent/delete-completed", () => {
      seen.push("agent/delete-completed");
    });

    await expect(agents().delete(created.id)).resolves.toBeUndefined();

    expect(seen).toEqual(["agent/deleted", "agent/delete-completed"]);
    expect(agents().get(created.id)).toBeUndefined();
    expect(pathExists(opened!.root, path.posix.dirname(created.filePath))).toBe(false);
    expect(fake.close).toHaveBeenCalledTimes(1);
    const logged = entries.filter((entry) => entry.level === "error" && entry.text.includes("close boom"));
    expect(logged).toHaveLength(1);
    expect(logged[0].text).toContain("failed to close the memory store of agent");
    expect(entries.filter((entry) => entry.level === "warn" && entry.text.includes("close boom"))).toEqual([]);
  });

  it("opens no store while the agent is being deleted, and leaves neither an open handle nor a directory behind", async () => {
    const createdStores: MemoryStorePort[] = [];
    await open({ storage: tracingStorage(createdStores) });
    const created = await agents().create("mem-agent", PROFILE_MEMORY_OFF);
    const service = memory();
    const store = await service.store(created.id);
    const attempts: Promise<unknown>[] = [];
    const attempt = (call: Promise<unknown>): void => {
      attempts.push(call.then(() => "resolved", (err: unknown) => err));
    };
    opened!.handle.ctx.on("agent/deleted", (agentId) => {
      for (const call of entryPointsOf(service, agentId)) attempt(call());
    });
    setImmediate(() => attempt(service.store(created.id)));

    await expect(agents().delete(created.id)).resolves.toBeUndefined();

    expect(attempts).toHaveLength(entryPointsOf(service, created.id).length + 1);
    expect(await Promise.all(attempts)).toEqual(attempts.map(() => expect.any(NotFoundError)));
    expect(createdStores).toEqual([store]);
    expect(isOpen(store)).toBe(false);
    expect(pathExists(opened!.root, path.posix.dirname(created.filePath))).toBe(false);
  });

  it("refuses an agent whose deletion has started even when it never opened a store", async () => {
    const createdStores: MemoryStorePort[] = [];
    await open({ storage: tracingStorage(createdStores) });
    const created = await agents().create("mem-agent", PROFILE_MEMORY_OFF);
    const service = memory();
    const outcomes: Promise<unknown>[] = [];
    opened!.handle.ctx.on("agent/deleted", (agentId) => {
      for (const call of entryPointsOf(service, agentId)) {
        outcomes.push(call().then(() => "resolved", (err: unknown) => (err as Error).message));
      }
    });

    await agents().delete(created.id);

    expect(outcomes).toHaveLength(entryPointsOf(service, created.id).length);
    expect(await Promise.all(outcomes)).toEqual(
      outcomes.map(() => `Agent "${created.id}" not found: its deletion has started`),
    );
    expect(createdStores).toEqual([]);
    expect(agents().get(created.id)).toBeUndefined();
  });

  it("closes every store when the project is disposed", async () => {
    await open();
    const [first, second] = await Promise.all([
      agents().create("mem-agent", PROFILE_MEMORY_OFF),
      agents().create("other-agent", PROFILE_MEMORY_OFF.replace("Mem Agent", "Other Agent")),
    ]);
    const [firstStore, secondStore] = await Promise.all([memory().store(first.id), memory().store(second.id)]);
    const closeFirst = vi.spyOn(firstStore, "close");
    const closeSecond = vi.spyOn(secondStore, "close");

    await opened!.handle.fiber.dispose();

    expect(closeFirst).toHaveBeenCalledTimes(1);
    expect(closeSecond).toHaveBeenCalledTimes(1);
    expect(isOpen(firstStore)).toBe(false);
    expect(isOpen(secondStore)).toBe(false);
    expect(opened!.handle.fiber.state).toBe(FIBER_STATE_CODE.DISPOSED);
  });

  it("closes every store and withdraws the service when the memory plugin is unloaded", async () => {
    await open({ plugins: [] });
    const plugin = opened!.handle.ctx.use(memoryPlugin);
    await plugin;
    const created = await agents().create("mem-agent", PROFILE_MEMORY_OFF);
    const store = await memory().store(created.id);
    const close = vi.spyOn(store, "close");

    await plugin.dispose();

    expect(opened!.handle.ctx.get("memory")).toBeUndefined();
    expect(close).toHaveBeenCalledTimes(1);
    expect(isOpen(store)).toBe(false);
    expect(agents().get(created.id)).toBeDefined();
    await expect(agents().delete(created.id)).resolves.toBeUndefined();
  });

  it("refuses every entry point after the service is unloaded, without opening a store", async () => {
    const createdStores: MemoryStorePort[] = [];
    await open({ plugins: [], storage: tracingStorage(createdStores) });
    const plugin = opened!.handle.ctx.use(memoryPlugin);
    await plugin;
    const [openedAgent, untouchedAgent] = await Promise.all([
      agents().create("mem-agent", PROFILE_MEMORY_OFF),
      agents().create("other-agent", PROFILE_MEMORY_OFF.replace("Mem Agent", "Other Agent")),
    ]);
    const service = memory();
    const store = await service.store(openedAgent.id);

    await plugin.dispose();

    for (const agentId of [untouchedAgent.id, openedAgent.id]) {
      for (const call of entryPointsOf(service, agentId)) {
        await expect(call()).rejects.toBeInstanceOf(NotFoundError);
        await expect(call()).rejects.toThrow("Memory service is disposed");
      }
    }
    expect(createdStores).toEqual([store]);
    expect(isOpen(store)).toBe(false);
    expect(agents().get(untouchedAgent.id)).toBeDefined();
  });
});
