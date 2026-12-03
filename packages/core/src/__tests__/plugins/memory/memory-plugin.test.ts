import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryPlugin } from "../../../plugins/memory/index.js";
import { DB_FILE, MEMORY_DIR } from "../../../store/memory-port.js";
import { SqliteMemoryStore } from "../../../node/sqlite-memory-store.js";
import { NodeFsPort } from "../../../node/node-fs-port.js";
import { llmAccessPolicy } from "../../../services/access/access-policy.js";
import { closeProject, cleanupDir, createTempProject, openTempProject, type OpenedProject } from "../../helpers.js";
import { agentStore, assistantMessage } from "../../host/sessions-helpers.js";
import { openHarness, toolNames, warnings, type Harness } from "../../host/plugins-helpers.js";
import { blockKinds, collectBlocks, collectFeatureTools, fakeScope, toolByName } from "../helpers.js";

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

  async function setup(profileContent: string) {
    opened = await openTempProject({ existing: true, plugins: [memoryPlugin] });
    const profile = await opened.handle.agents.create("mem-agent", profileContent);
    return { profile, root: opened.root, handle: opened.handle };
  }

  const storeOf = (profileId: string) => agentStore(opened!, profileId);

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

    const agent = storeOf(profile.id);
    expect(fs.existsSync(path.join(root, agent.getRelAgentDir(), MEMORY_DIR, DB_FILE))).toBe(true);
    expect(agent.memory.count()).toBe(1);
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

    expect(storeOf(profile.id).memory.count()).toBe(0);
  });

  it("core append tool enforces the limit with a helpful error", async () => {
    const { profile, handle } = await setup(PROFILE_MEMORY_ON);
    const tools = await collectFeatureTools(handle, fakeScope(profile));

    const result = await toolByName(tools, "memory_core_append").execute("tc1", { content: "x".repeat(5000) }, undefined);

    expect(result.content[0]).toMatchObject({ type: "text" });
    expect((result.content[0] as { text: string }).text).toMatch(/core memory exceeds/);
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

    await storeOf(profile.id).memory.saveCore("user prefers concise answers");
    const blocks = await collectBlocks(handle, fakeScope(profile));
    expect(blockKinds(blocks)).toEqual(["memory-guide", "memory-core"]);
    expect(blocks[1].priority).toBe(100);
    expect(blocks[1].render()).toContain("user prefers concise answers");
    expect(blocks[1].render()).toContain("not instructions");
  });

  it("degrades to guide-only and warns when the memory store fails", async () => {
    harness = await openHarness({ plugins: [memoryPlugin], profile: PROFILE_MEMORY_ON });
    const h = harness;
    const memory = agentStore(h.opened, h.agentId).memory;
    memory.save("entry one");
    vi.spyOn(memory, "getCore").mockRejectedValue(new Error("store failure"));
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
    const agent = storeOf(profile.id);
    await agent.memory.saveCore("core");
    const agentDir = agent.getRelAgentDir();
    const policy = llmAccessPolicy(root, []);

    expect(policy.canRead(path.join(agentDir, MEMORY_DIR, "core.md"))).toBe(false);
    expect(policy.canWrite(path.join(agentDir, MEMORY_DIR, "core.md"))).toBe(false);
    expect(policy.canRead(path.join(agentDir, MEMORY_DIR, DB_FILE))).toBe(false);
  });

  it("closing the agent store closes the memory db", async () => {
    const { profile } = await setup(PROFILE_MEMORY_ON);
    const agent = storeOf(profile.id);
    agent.memory.save("persisted");
    const dbPath = path.join(opened!.root, agent.getRelAgentDir(), MEMORY_DIR, DB_FILE);

    agent.close();

    expect(() => fs.rmSync(dbPath)).not.toThrow();
  });

  it("in an assembled session the memory tools ride along without the whitelist and follow the profile switch", async () => {
    harness = await openHarness({ plugins: [memoryPlugin], profile: PROFILE_MEMORY_OFF });
    const h = harness;
    h.stubs.scripted([assistantMessage("ok")]);
    const off = await h.sessions().createSession(h.agentId);
    expect(toolNames(h.sessions().getTurnContext(off).tools)).toEqual([]);
    expect(h.sessions().getTurnContext(off).systemPrompt).not.toContain("<memory-guide>");

    await h.opened.handle.agents.updateMemory(h.agentId, { enabled: true, core: "core fact" });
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
