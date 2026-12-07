import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ValidationError } from "@spherse/core";
import { memoryGroup } from "../../../methods/memory-group.js";
import { mountGroup } from "../../../testing.js";
import {
  agentDir,
  conn,
  createAgent,
  dataOf,
  expectMethodMissing,
  memoryOf,
  projectPool,
  withoutPlugins,
} from "./support.js";

const MEMORY_METHODS = [
  "agents.getMemoryConfig",
  "agents.updateMemoryConfig",
  "agents.listMemoryEntries",
  "agents.updateMemoryEntry",
  "agents.deleteMemoryEntry",
];

const CORE_LIMIT = 4000;

describe("rpc-memory on a real core project", () => {
  const pool = projectPool();

  afterEach(() => pool.closeAll());

  it("registers exactly the five memory methods as an optional group", async () => {
    const project = await pool.open({ groups: [memoryGroup] });

    expect(memoryGroup).toMatchObject({ name: "rpc-memory", inject: ["memory"], optional: true });
    expect([...project.rpc.methods.keys()]).toEqual(MEMORY_METHODS);
  });

  it("reads the default config and persists enabled plus core to the profile and the memory dir", async () => {
    const project = await pool.open({ groups: [memoryGroup] });
    const agent = await createAgent(project);
    const ref = { id: agent.id };
    const corePath = path.join(agentDir(project, agent), "memory", "core.md");

    expect(dataOf(await project.call("agents.getMemoryConfig", ref))).toEqual({
      enabled: false,
      core: "",
      coreLimit: CORE_LIMIT,
    });

    expect(
      dataOf(await project.call("agents.updateMemoryConfig", { ...ref, enabled: true, core: "user prefers concise answers" })),
    ).toEqual({ enabled: true, core: "user prefers concise answers", coreLimit: CORE_LIMIT });
    expect(project.handle.agents.getProfile(agent.id)?.memory).toEqual({ enabled: true });
    expect(fs.readFileSync(corePath, "utf-8")).toBe("user prefers concise answers");

    expect(dataOf(await project.call("agents.updateMemoryConfig", { ...ref, enabled: false }))).toEqual({
      enabled: false,
      core: "user prefers concise answers",
      coreLimit: CORE_LIMIT,
    });
    expect(project.handle.agents.getProfile(agent.id)?.memory).toEqual({ enabled: false });
    expect(fs.readFileSync(corePath, "utf-8")).toBe("user prefers concise answers");
  });

  it("maps validation errors raised by the service to -32602 and leaves the stored core untouched", async () => {
    const project = await pool.open({ groups: [memoryGroup] });
    const agent = await createAgent(project);
    const ref = { id: agent.id };
    await project.call("agents.updateMemoryConfig", { ...ref, core: "keep me" });

    expect(await project.call("agents.updateMemoryConfig", { ...ref, core: "x".repeat(CORE_LIMIT + 1) })).toMatchObject({
      ok: false,
      error: { code: -32602, message: `core memory exceeds ${CORE_LIMIT} characters` },
    });
    expect(dataOf(await project.call("agents.getMemoryConfig", ref))).toEqual({
      enabled: false,
      core: "keep me",
      coreLimit: CORE_LIMIT,
    });
  });

  it("lists, updates and deletes entries held by the real memory service", async () => {
    const project = await pool.open({ groups: [memoryGroup] });
    const agent = await createAgent(project);
    const ref = { id: agent.id };
    const store = await memoryOf(project).store(agent.id);
    const saved = await store.save("用户喜欢绿茶", ["偏好"]);
    await store.save("用户养了一只猫", ["生活"]);

    expect(dataOf<{ entries: unknown[] }>(await project.call("agents.listMemoryEntries", ref)).entries).toHaveLength(2);
    const hits = dataOf<{ entries: Array<{ id: string; content: string; tags?: string[] }> }>(
      await project.call("agents.listMemoryEntries", { ...ref, q: "  绿茶  " }),
    ).entries;
    expect(hits).toEqual([expect.objectContaining({ id: saved.id, content: "用户喜欢绿茶", tags: ["偏好"] })]);

    expect(
      dataOf(await project.call("agents.updateMemoryEntry", { ...ref, entryId: saved.id, content: "用户改喝红茶了", tags: ["偏好"] })),
    ).toMatchObject({ id: saved.id, content: "用户改喝红茶了", tags: ["偏好"] });
    expect((await store.list()).find((entry) => entry.id === saved.id)?.content).toBe("用户改喝红茶了");

    expect(await project.call("agents.updateMemoryEntry", { ...ref, entryId: "no-such-id", content: "x" })).toMatchObject({
      ok: false,
      error: { code: 100 },
    });
    expect(
      await project.call("agents.updateMemoryEntry", {
        ...ref,
        entryId: saved.id,
        tags: ["1", "2", "3", "4", "5", "6", "7", "8", "9"],
      }),
    ).toMatchObject({ ok: false, error: { code: -32602, message: "memory tags allow at most 8 entries" } });

    expect(dataOf(await project.call("agents.deleteMemoryEntry", { ...ref, entryId: saved.id }))).toEqual({ ok: true });
    expect(
      dataOf<{ entries: unknown[] }>(await project.call("agents.listMemoryEntries", ref)).entries,
    ).toEqual([expect.objectContaining({ content: "用户养了一只猫" })]);
  });

  it("maps an unknown agent to 100 on every method", async () => {
    const project = await pool.open({ groups: [memoryGroup] });
    const ref = { id: "nobody" };
    const notFound = { ok: false, error: { code: 100, message: 'Agent "nobody" not found' } };

    expect(await project.call("agents.getMemoryConfig", ref)).toMatchObject(notFound);
    expect(await project.call("agents.updateMemoryConfig", { ...ref, core: "x" })).toMatchObject(notFound);
    expect(await project.call("agents.listMemoryEntries", ref)).toMatchObject(notFound);
    expect(await project.call("agents.updateMemoryEntry", { ...ref, entryId: "e", content: "x" })).toMatchObject(notFound);
    expect(await project.call("agents.deleteMemoryEntry", { ...ref, entryId: "e" })).toMatchObject(notFound);
  });

  it("stays unregistered while the memory plugin is absent and follows it when it is mounted and unmounted", async () => {
    const removal = withoutPlugins("memory");
    const project = await pool.open({ groups: [memoryGroup], plugins: removal.plugins });
    const agent = await createAgent(project);
    const ref = { id: agent.id };
    expect(removal.removed.map((component) => component.name)).toEqual(["memory"]);

    expect(project.rpc.methods.size).toBe(0);
    expectMethodMissing(await project.call("agents.getMemoryConfig", ref), "agents.getMemoryConfig");
    expectMethodMissing(await project.call("agents.listMemoryEntries", ref), "agents.listMemoryEntries");
    expect(memoryGroup.methodSchemas.size).toBe(MEMORY_METHODS.length);
    expect(await project.call("agents.getMemoryConfig", {})).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for agents.getMemoryConfig" },
    });

    const plugin = project.handle.ctx.use(removal.removed[0]);
    await plugin;

    expect([...project.rpc.methods.keys()]).toEqual(MEMORY_METHODS);
    expect(dataOf(await project.call("agents.getMemoryConfig", ref))).toEqual({
      enabled: false,
      core: "",
      coreLimit: CORE_LIMIT,
    });
    expect(await project.call("agents.updateMemoryConfig", { ...ref, core: "x".repeat(CORE_LIMIT + 1) })).toMatchObject({
      ok: false,
      error: { code: -32602 },
    });

    await plugin.dispose();

    expect(project.rpc.methods.size).toBe(0);
    expectMethodMissing(await project.call("agents.getMemoryConfig", ref), "agents.getMemoryConfig");
    expectMethodMissing(
      await project.call("agents.deleteMemoryEntry", { ...ref, entryId: "e1" }),
      "agents.deleteMemoryEntry",
    );
  });
});

describe("rpc-memory error mapping", () => {
  it("turns a ValidationError from the service into -32602 on every method", async () => {
    const failure = () => {
      throw new ValidationError("core memory exceeds 4000 characters");
    };
    const memory = {
      get: vi.fn(async () => failure()),
      update: vi.fn(async () => failure()),
      listEntries: vi.fn(async () => failure()),
      updateEntry: vi.fn(async () => failure()),
      deleteEntry: vi.fn(async () => failure()),
    };
    const mounted = await mountGroup(memoryGroup, { services: { memory } });
    const params = { projectId: "p1", id: "a1", entryId: "e1" };

    for (const method of MEMORY_METHODS) {
      const entry = mounted.methods.get(method);
      if (!entry) throw new Error(`${method} missing`);
      await expect(entry.handler(params, conn)).rejects.toMatchObject({
        code: -32602,
        message: "core memory exceeds 4000 characters",
      });
    }
    expect(memory.deleteEntry).toHaveBeenCalledWith("a1", "e1");
    await mounted.dispose();
  });

  it("forwards arguments verbatim and lets other errors pass through untouched", async () => {
    const entry = { id: "e1", content: "fact", tags: ["alpha"], kind: "note", createdAt: 1, updatedAt: 2 };
    const memory = {
      get: vi.fn(async () => ({ enabled: true, core: "core text", coreLimit: 4000 })),
      update: vi.fn(async () => ({ enabled: false, core: "", coreLimit: 4000 })),
      listEntries: vi.fn(async () => [entry]),
      updateEntry: vi.fn(async () => entry),
      deleteEntry: vi.fn(async () => {
        throw new Error("store is closed");
      }),
    };
    const mounted = await mountGroup(memoryGroup, { services: { memory } });
    const ref = { projectId: "p1", id: "a1" };

    expect(await mounted.methods.get("agents.getMemoryConfig")?.handler(ref, conn)).toEqual({
      enabled: true,
      core: "core text",
      coreLimit: 4000,
    });
    expect(await mounted.methods.get("agents.updateMemoryConfig")?.handler(ref, conn)).toEqual({
      enabled: false,
      core: "",
      coreLimit: 4000,
    });
    expect(memory.update).toHaveBeenCalledWith("a1", {});
    await mounted.methods.get("agents.updateMemoryConfig")?.handler({ ...ref, enabled: true, core: "c" }, conn);
    expect(memory.update).toHaveBeenLastCalledWith("a1", { enabled: true, core: "c" });

    const { kind: _kind, ...wireEntry } = entry;
    expect(await mounted.methods.get("agents.listMemoryEntries")?.handler(ref, conn)).toEqual({ entries: [wireEntry] });
    expect(memory.listEntries).toHaveBeenCalledWith("a1", undefined);
    expect(
      await mounted.methods.get("agents.updateMemoryEntry")?.handler({ ...ref, entryId: "e1", tags: ["b"] }, conn),
    ).toEqual(wireEntry);
    expect(memory.updateEntry).toHaveBeenCalledWith("a1", "e1", { tags: ["b"] });
    await expect(
      mounted.methods.get("agents.deleteMemoryEntry")?.handler({ ...ref, entryId: "e1" }, conn),
    ).rejects.toThrow("store is closed");
    await mounted.dispose();
  });
});
