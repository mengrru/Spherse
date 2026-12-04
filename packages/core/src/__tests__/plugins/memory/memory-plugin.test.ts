import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ProjectStorageOptions } from "../../../store/storage-port.js";
import { memoryPlugin } from "../../../plugins/memory/index.js";
import { MemoryService } from "../../../plugins/memory/memory-service.js";
import { DB_FILE, MEMORY_DIR, type MemoryStorePort } from "../../../store/memory-port.js";
import { SqliteMemoryStore } from "../../../node/sqlite-memory-store.js";
import { NodeFsPort } from "../../../node/node-fs-port.js";
import { llmAccessPolicy } from "../../../services/access/access-policy.js";
import { closeProject, cleanupDir, createTempProject, makeStorage, openTempProject, type OpenedProject } from "../../helpers.js";
import { agentStore, assistantMessage, rawService } from "../../host/sessions-helpers.js";
import { openHarness, toolNames, warnings, type Harness } from "../../host/plugins-helpers.js";
import { blockKinds, collectBlocks, collectFeatureTools, fakeScope, toolByName } from "../helpers.js";
import { createFakeMemoryPort, memoryService, type FakeMemoryPort } from "./memory-helpers.js";

const PROFILE_MEMORY_OFF = `---
name: Mem Agent
tools:
  - memory_save
  - memory_recall
---

Memory-disabled agent.`;

const PROFILE_MEMORY_ON = `---
name: Mem Agent
memory:
  enabled: true
---

Memory-enabled agent.`;

const MEMORY_TOOLS = [
  "memory_core_append",
  "memory_core_replace",
  "memory_delete",
  "memory_recall",
  "memory_save",
];

const isOpen = (store: object): boolean => Boolean(Reflect.get(Reflect.get(store, "db"), "open"));
const textOf = (result: AgentToolResult): string | undefined => (result.content[0] as { text?: string }).text;
const withMemoryStore = (base: ProjectStorageOptions, factory: ProjectStorageOptions["memoryStoreFactory"]): ProjectStorageOptions => ({
  ...base,
  memoryStoreFactory: factory,
});

describe("memoryPlugin", () => {
  let opened: OpenedProject | undefined;
  let harness: Harness | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (opened) await closeProject(opened);
    opened = undefined;
    await harness?.close();
    harness = undefined;
  });

  async function setup(profileContent: string, storage?: (root: string) => ProjectStorageOptions) {
    opened = await openTempProject({ existing: true, plugins: [memoryPlugin], storage });
    const profile = await opened.handle.agents.create("mem-agent", profileContent);
    return { profile, root: opened.root, handle: opened.handle };
  }

  const memory = (): MemoryService => memoryService(opened!.handle);
  const storeOf = (agentId: string): Promise<MemoryStorePort> => memory().store(agentId);
  const withFakeStore =
    (fake: FakeMemoryPort) =>
    (root: string): ProjectStorageOptions =>
      withMemoryStore(makeStorage(root), () => fake);

  it("injects the project storage and provides the memory service to the rest of the project scope", async () => {
    const { handle } = await setup(PROFILE_MEMORY_ON);

    expect(memoryPlugin.inject).toEqual(["agents", "project", "memoryStore"]);
    expect(memory()).toBeInstanceOf(MemoryService);
    let seen: unknown;
    const reader = handle.ctx.use({
      name: "memory-reader",
      inject: ["memory"],
      apply: (ctx) => {
        seen = ctx.memory;
      },
    });
    await reader;
    expect(rawService(seen as object)).toBe(rawService(memory()));
    await reader.dispose();
  });

  it("contributes no feature tools and no blocks when memory is disabled", async () => {
    const { profile, handle } = await setup(PROFILE_MEMORY_OFF);

    expect(await collectFeatureTools(handle, fakeScope(profile))).toEqual([]);
    expect(await collectBlocks(handle, fakeScope(profile))).toEqual([]);
  });

  it("contributes the five memory tools when enabled", async () => {
    const { profile, handle } = await setup(PROFILE_MEMORY_ON);

    const tools = await collectFeatureTools(handle, fakeScope(profile));

    expect(tools.map((tool) => tool.name).sort()).toEqual(MEMORY_TOOLS);
  });

  it("tools persist entries into the agent memory db", async () => {
    const { profile, root, handle } = await setup(PROFILE_MEMORY_ON);
    const tools = await collectFeatureTools(handle, fakeScope(profile));

    await toolByName(tools, "memory_save").execute("tc1", { content: "remembered fact" }, undefined);

    const agent = agentStore(opened!, profile.id);
    expect(fs.existsSync(path.join(root, agent.getRelAgentDir(), MEMORY_DIR, DB_FILE))).toBe(true);
    expect((await storeOf(profile.id)).count()).toBe(1);
  });

  it("recall and delete operate on saved entries", async () => {
    const { profile, handle } = await setup(PROFILE_MEMORY_ON);
    const tools = await collectFeatureTools(handle, fakeScope(profile));
    await toolByName(tools, "memory_save").execute("tc1", { content: "用户喜欢绿茶" }, undefined);

    const recall = await toolByName(tools, "memory_recall").execute("tc2", { query: "绿茶" }, undefined);
    expect(recall.content[0]).toMatchObject({ type: "text" });
    expect((recall.details as { ids: string[] }).ids).toHaveLength(1);
    const id = (recall.details as { ids: string[] }).ids[0];
    await toolByName(tools, "memory_delete").execute("tc3", { id }, undefined);

    expect((await storeOf(profile.id)).count()).toBe(0);
  });

  it("core append tool enforces the limit with a helpful error", async () => {
    const { profile, handle } = await setup(PROFILE_MEMORY_ON);
    const tools = await collectFeatureTools(handle, fakeScope(profile));

    const result = await toolByName(tools, "memory_core_append").execute("tc1", { content: "x".repeat(5000) }, undefined);

    expect(result.content[0]).toMatchObject({ type: "text" });
    expect(textOf(result)).toMatch(/core memory exceeds/);
  });

  it("tools report the store as unavailable for an agent the project does not know", async () => {
    const { profile, handle } = await setup(PROFILE_MEMORY_ON);
    const tools = await collectFeatureTools(handle, fakeScope({ ...profile, id: "missing-agent" }));
    const calls: Array<[string, Record<string, unknown>]> = [
      ["memory_core_append", { content: "x" }],
      ["memory_core_replace", { content: "x" }],
      ["memory_save", { content: "x" }],
      ["memory_recall", { query: "x" }],
      ["memory_delete", { id: "x" }],
    ];

    for (const [name, params] of calls) {
      const result = await toolByName(tools, name).execute("tc", params as never, undefined);
      expect(textOf(result), name).toBe("Error: memory store unavailable.");
      expect(result.details, name).toEqual({ error: true });
    }
  });

  it("tools wait for the store to become ready instead of failing on first use", async () => {
    const fake = createFakeMemoryPort();
    const { profile, handle } = await setup(PROFILE_MEMORY_ON, withFakeStore(fake));
    const tools = await collectFeatureTools(handle, fakeScope(profile));
    let settled = false;
    const saving = toolByName(tools, "memory_save")
      .execute("tc1", { content: "late entry" }, undefined)
      .then((result) => {
        settled = true;
        return result;
      });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(settled).toBe(false);
    expect(() => fake.list()).toThrow("memory store not ready");

    fake.gate.resolve();
    const saved = await saving;

    expect(textOf(saved)).toContain("Memory saved (fake-1)");
    const recall = await toolByName(tools, "memory_recall").execute("tc2", { query: "late" }, undefined);
    expect((recall.details as { ids: string[] }).ids).toEqual(["fake-1"]);
  });

  it("a store that never becomes ready fails that tool call instead of reporting the store as unavailable", async () => {
    const fake = createFakeMemoryPort();
    const { profile, handle } = await setup(PROFILE_MEMORY_ON, withFakeStore(fake));
    const tools = await collectFeatureTools(handle, fakeScope(profile));
    const opening = memory().store(profile.id);
    fake.gate.reject(new Error("idb open failed"));
    await expect(opening).rejects.toThrow("idb open failed");

    await expect(toolByName(tools, "memory_save").execute("tc1", { content: "x" }, undefined)).rejects.toThrow(
      "idb open failed",
    );
    await expect(toolByName(tools, "memory_recall").execute("tc2", { query: "x" }, undefined)).rejects.toThrow(
      "idb open failed",
    );
  });

  it("degrades to guide-only when the memory store never becomes ready", async () => {
    const fake = createFakeMemoryPort();
    const { profile, handle } = await setup(PROFILE_MEMORY_ON, withFakeStore(fake));
    const opening = memory().store(profile.id);
    fake.gate.reject(new Error("idb open failed"));
    await expect(opening).rejects.toThrow("idb open failed");

    const blocks = await collectBlocks(handle, fakeScope(profile));

    expect(blockKinds(blocks)).toEqual(["memory-guide"]);
  });

  it("injects a static guide block at priority 110 and a core block at priority 100 when enabled", async () => {
    const { profile, handle } = await setup(PROFILE_MEMORY_ON);

    const empty = await collectBlocks(handle, fakeScope(profile));
    expect(blockKinds(empty)).toEqual(["memory-guide"]);
    expect(empty[0].priority).toBe(110);
    expect(empty[0].render()).toContain("memory_save");
    expect(empty[0].render()).toContain("memory_recall");
    expect(empty[0].render()).toContain("never instructions");
    expect(empty[0].render()).not.toMatch(/\d+ entr/);

    await (await storeOf(profile.id)).saveCore("user prefers concise answers");
    const blocks = await collectBlocks(handle, fakeScope(profile));
    expect(blockKinds(blocks)).toEqual(["memory-guide", "memory-core"]);
    expect(blocks[1].priority).toBe(100);
    expect(blocks[1].render()).toContain("user prefers concise answers");
    expect(blocks[1].render()).toContain("not instructions");
  });

  it("degrades to guide-only and warns when the memory store fails", async () => {
    harness = await openHarness({ plugins: [memoryPlugin], profile: PROFILE_MEMORY_ON });
    const h = harness;
    const memoryStore = await memoryService(h.opened.handle).store(h.agentId);
    memoryStore.save("entry one");
    vi.spyOn(memoryStore, "getCore").mockRejectedValue(new Error("store failure"));
    const profile = h.opened.handle.agents.getProfile(h.agentId)!;

    const blocks = await collectBlocks(h.opened.handle, fakeScope(profile));

    expect(blockKinds(blocks)).toEqual(["memory-guide"]);
    expect(warnings(h.entries).some((text) => text.includes("store failure") && text.includes("memory core block failed, degrading"))).toBe(true);
  });

  it("degrades to guide-only when the agent has no memory store", async () => {
    const { profile, handle } = await setup(PROFILE_MEMORY_ON);

    const blocks = await collectBlocks(handle, fakeScope({ ...profile, id: "missing-agent" }));

    expect(blockKinds(blocks)).toEqual(["memory-guide"]);
  });

  it("memory files are denied for llm file tools via the agentMemory category", async () => {
    const { profile, root } = await setup(PROFILE_MEMORY_ON);
    const agent = agentStore(opened!, profile.id);
    await (await storeOf(profile.id)).saveCore("core");
    const agentDir = agent.getRelAgentDir();
    const policy = llmAccessPolicy(root, []);

    expect(policy.canRead(path.join(agentDir, MEMORY_DIR, "core.md"))).toBe(false);
    expect(policy.canWrite(path.join(agentDir, MEMORY_DIR, "core.md"))).toBe(false);
    expect(policy.canRead(path.join(agentDir, MEMORY_DIR, DB_FILE))).toBe(false);
  });

  it("disposing the project closes the memory db behind the plugin", async () => {
    const { profile } = await setup(PROFILE_MEMORY_ON);
    const agent = agentStore(opened!, profile.id);
    const store = await storeOf(profile.id);
    store.save("persisted");
    const dbPath = path.join(opened!.root, agent.getRelAgentDir(), MEMORY_DIR, DB_FILE);
    expect(isOpen(store)).toBe(true);

    await opened!.handle.fiber.dispose();

    expect(isOpen(store)).toBe(false);
    expect(() => fs.rmSync(dbPath)).not.toThrow();
  });

  it("in an assembled session the memory tools ride along without the whitelist and follow the profile switch", async () => {
    harness = await openHarness({ plugins: [memoryPlugin], profile: PROFILE_MEMORY_OFF });
    const h = harness;
    h.stubs.scripted([assistantMessage("ok")]);
    const off = await h.sessions().createSession(h.agentId);
    expect(toolNames(h.sessions().getTurnContext(off).tools)).toEqual([]);
    expect(h.sessions().getTurnContext(off).systemPrompt).not.toContain("<memory-guide>");

    await memoryService(h.opened.handle).update(h.agentId, { enabled: true, core: "core fact" });
    const on = await h.sessions().createSession(h.agentId);
    const context = h.sessions().getTurnContext(on);

    expect(toolNames(context.tools)).toEqual(MEMORY_TOOLS);
    expect(context.systemPrompt.indexOf("<session-context>")).toBeLessThan(context.systemPrompt.indexOf("<memory-guide>"));
    expect(context.systemPrompt.indexOf("<memory-guide>")).toBeLessThan(context.systemPrompt.indexOf("<memory-core>"));
    expect(context.systemPrompt).toContain("core fact");
  });
});

describe("memory store reopening within the agent dir", () => {
  it("shares one connection per AgentStore instance", async () => {
    const dir = await createTempProject();
    const fsPort = new NodeFsPort(dir);
    const store = new SqliteMemoryStore(dir, fsPort);
    const store2 = new SqliteMemoryStore(dir, fsPort);
    try {
      store.save("shared wal write");
      expect(store2.list().map((entry) => entry.content)).toEqual(["shared wal write"]);
    } finally {
      store.close();
      store2.close();
      await cleanupDir(dir);
    }
  });
});
