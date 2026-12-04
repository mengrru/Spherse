import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIBER_STATE_CODE, symbols } from "../../cordis.js";
import { createAgentHost } from "../../host/create-agent-host.js";
import { openProject } from "../../host/open-project.js";
import { AgentsService } from "../../services/agents/agents-service.js";
import type { AgentProfile } from "../../types.js";
import {
  closeProject,
  createRecordingLogger,
  createTempProject,
  makeStorage,
  openTempProject,
  pathExists,
  type LogEntry,
  type OpenedProject,
} from "../helpers.js";

const VALID_PROFILE = `---
name: World Builder
model: gemini-2.5-pro
tools:
  - read_file
---

You are a world building assistant.`;

const PROFILE_MEMORY_OFF = `---
name: Mem Agent
tools:
  - memory_save
  - memory_recall
---

Memory-disabled agent.`;

describe("AgentsService — agent management", () => {
  let opened: OpenedProject;

  beforeEach(async () => {
    opened = await openTempProject({ existing: true });
  });

  afterEach(async () => {
    await closeProject(opened);
  });

  const agents = () => opened.handle.agents;

  it("starts with no agents", () => {
    expect(agents().list()).toEqual([]);
    expect(agents().get("nobody")).toBeUndefined();
    expect(agents().getProfile("nobody")).toBeNull();
    expect(agents()).toBeInstanceOf(AgentsService);
  });

  it("creates an agent", async () => {
    const profile = await agents().create("world-builder", VALID_PROFILE);

    expect(profile.name).toBe("World Builder");
    expect(agents().list()).toHaveLength(1);
    expect(agents().get(profile.id)!.getProfile().name).toBe("World Builder");
    expect(agents().getProfile(profile.id)).toEqual(profile);
  });

  it("lists agents sorted by createdAt descending (newest first)", async () => {
    const profile = (createdAt: number): string =>
      VALID_PROFILE.replace(
        "model: gemini-2.5-pro",
        `model: gemini-2.5-pro\ncreatedAt: ${createdAt}`,
      );

    await agents().create("old-agent", profile(1000));
    await agents().create("new-agent", profile(3000));
    await agents().create("mid-agent", profile(2000));

    const list = agents().list();
    expect(list.map((a) => a.createdAt)).toEqual([3000, 2000, 1000]);
  });

  it("gets agent by id", async () => {
    const created = await agents().create("world-builder", VALID_PROFILE);
    const id = created.id;
    expect(agents().get(id)).toBeDefined();
    expect(agents().get("nonexistent")).toBeUndefined();
    expect(agents().getProfile("nonexistent")).toBeNull();
  });

  it("updateMcp persists config and emits agent/updated", async () => {
    const created = await agents().create("world-builder", VALID_PROFILE);
    const id = created.id;

    const seen: string[] = [];
    const listener = (profile: AgentProfile): void => {
      seen.push(profile.id);
    };
    opened.handle.ctx.on("agent/updated", listener);

    const saved = await agents().updateMcp(id, {
      servers: [{ id: "s1", name: "fs", enabled: true, transport: "stdio", command: "npx" }],
    });

    expect(saved.servers).toHaveLength(1);
    expect(await agents().get(id)!.mcp.getConfig()).toEqual(saved);
    expect(await agents().getMcp(id)).toEqual(saved);
    expect(seen).toEqual([id]);
  });

  it("loads agents on open", async () => {
    await agents().create("world-builder", VALID_PROFILE);
    await agents().create("lore-keeper", VALID_PROFILE.replace("World Builder", "Lore Keeper"));
    await opened.handle.fiber.dispose();

    const reopened = await openProject(opened.host.ctx, { projectRoot: opened.root, storage: makeStorage(opened.root) });
    try {
      expect(reopened.agents.list()).toHaveLength(2);
      expect(reopened.agents.list().map((a) => a.name).sort()).toEqual(["Lore Keeper", "World Builder"]);
    } finally {
      await reopened.fiber.dispose();
    }
  });

  it("deletes an agent", async () => {
    const created = await agents().create("world-builder", VALID_PROFILE);
    const id = created.id;

    await agents().delete(id);

    expect(agents().list()).toHaveLength(0);
    expect(agents().get(id)).toBeUndefined();
    expect(pathExists(opened.root, path.posix.dirname(created.filePath))).toBe(false);
    await expect(agents().delete(id)).resolves.toBeUndefined();
  });

  it("sanitizes unsafe slug input instead of writing outside the agents dir", async () => {
    const created = await agents().create("../bad", VALID_PROFILE);
    const slug = created.slug;
    expect(slug).toMatch(/^bad-[0-9a-f]{6}$/);
    expect(pathExists(opened.root, `.spherse/agents/${slug}/profile.md`)).toBe(true);
  });

  it("derives the slug from the profile name when no slug base is given", async () => {
    const created = await agents().create(undefined, VALID_PROFILE);
    expect(created.slug).toMatch(/^world-builder-[0-9a-f]{6}$/);
  });

  it("avoids slug collisions between agents with the same name", async () => {
    const a = await agents().create("world-builder", VALID_PROFILE);
    const b = await agents().create("world-builder", VALID_PROFILE);
    expect(a.slug).not.toBe(b.slug);
  });

  it("rejects profile without name", async () => {
    await expect(
      agents().create("bad-agent", "---\ntools:\n  - read_file\n---\ncontent"),
    ).rejects.toThrow("agent profile name is required");
  });

  it("exposes a project-relative POSIX filePath that survives reopen", async () => {
    const created = await agents().create("world-builder", VALID_PROFILE);

    expect(created.filePath).toBe(`.spherse/agents/${created.slug}/profile.md`);
    expect(path.isAbsolute(created.filePath)).toBe(false);
    expect(pathExists(opened.root, created.filePath)).toBe(true);

    await opened.handle.fiber.dispose();
    const reopened = await openProject(opened.host.ctx, { projectRoot: opened.root, storage: makeStorage(opened.root) });
    try {
      expect(reopened.agents.getProfile(created.id)!.filePath).toBe(created.filePath);
    } finally {
      await reopened.fiber.dispose();
    }
  });

  it("agent store provides sessions and triggers getters", async () => {
    const created = await agents().create("world-builder", VALID_PROFILE);
    const agentStore = agents().get(created.id)!;

    const sessionId = agentStore.sessions.createSession("Test");
    expect(agentStore.sessions.getSession(sessionId)).not.toBeNull();

    await agentStore.triggers.create({
      id: "trig-1",
      enabled: true,
      type: "time",
      cron: "0 9 * * *",
      mode: "new_session",
      message: "hello",
      notify: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    expect(await agentStore.triggers.list()).toHaveLength(1);
  });
});

describe("AgentsService — agent-facing facades", () => {
  let opened: OpenedProject;

  beforeEach(async () => {
    opened = await openTempProject({ existing: true });
  });

  afterEach(async () => {
    await closeProject(opened);
  });

  const agents = () => opened.handle.agents;

  it("update saves the profile and the theme and reports the fresh profile", async () => {
    const created = await agents().create("world-builder", VALID_PROFILE);
    const updated = `---
name: World Builder
model: gemini-2.5-pro
tools:
  - read_file
  - generate_image
---

You are a world building assistant.`;

    const profile = await agents().update(created.id, updated, ":root { --a: 1; }");

    expect(profile.tools).toEqual(["read_file", "generate_image"]);
    expect(agents().getProfile(created.id)!.tools).toEqual(["read_file", "generate_image"]);
    expect(await agents().getRawContent(created.id)).toContain("generate_image");
    expect(await agents().getTheme(created.id)).toBe(":root { --a: 1; }");
    await agents().saveTheme(created.id, ":root { --a: 2; }");
    expect(await agents().getTheme(created.id)).toBe(":root { --a: 2; }");
  });

  it("returns neutral values for unknown agents on reads and throws on writes", async () => {
    expect(await agents().getRawContent("ghost")).toBeNull();
    expect(await agents().getTheme("ghost")).toBe("");
    await expect(agents().saveTheme("ghost", "x")).rejects.toThrow('Agent "ghost" not found');
    await expect(agents().getMcp("ghost")).rejects.toThrow('Agent "ghost" not found');
    await expect(agents().update("ghost", VALID_PROFILE)).rejects.toThrow('Agent "ghost" not found');
    await expect(
      agents().updateFrontmatter("ghost", () => {}),
    ).rejects.toThrow('Agent "ghost" not found');
    await expect(agents().updateMcp("ghost", { servers: [] })).rejects.toThrow('Agent "ghost" not found');
  });

  it("updateFrontmatter mutates frontmatter and keeps the system prompt", async () => {
    const created = await agents().create("world-builder", VALID_PROFILE);

    const profile = await agents().updateFrontmatter(created.id, (data) => {
      data.model = "gpt-5";
    });

    expect(profile.model).toBe("gpt-5");
    expect(profile.id).toBe(created.id);
    expect(profile.systemPrompt).toBe("You are a world building assistant.");
  });

  it("toggling memory enabled emits agent/updated and persists frontmatter", async () => {
    const created = await agents().create("mem-agent", PROFILE_MEMORY_OFF);
    const events: string[] = [];
    opened.handle.ctx.on("agent/updated", (profile: AgentProfile) => events.push(profile.id));

    const before = await agents().getMemory(created.id);
    expect(before).toEqual({ enabled: false, core: "", coreLimit: 4000 });

    const after = await agents().updateMemory(created.id, { enabled: true, core: "core fact" });
    expect(after.enabled).toBe(true);
    expect(after.core).toBe("core fact");

    expect(events).toEqual([created.id]);
    const profile = agents().get(created.id)!.getProfile();
    expect(profile.memory).toEqual({ enabled: true });
    expect(profile.systemPrompt).toBe("Memory-disabled agent.");
    expect(agents().getProfile(created.id)!.memory).toEqual({ enabled: true });

    await agents().updateMemory(created.id, { enabled: true });
    expect(events).toHaveLength(1);

    await expect(agents().updateMemory(created.id, { core: "x".repeat(4001) })).rejects.toThrow(
      /exceeds/,
    );
  });

  it("lists, updates and deletes memory entries", async () => {
    const created = await agents().create("mem-agent", PROFILE_MEMORY_OFF);
    const saved = agents().get(created.id)!.memory.save("a fact", ["tag"]);

    expect(agents().listMemoryEntries(created.id).map((e) => e.id)).toEqual([saved.id]);
    agents().get(created.id)!.memory.save("another note");

    expect(agents().listMemoryEntries(created.id, "another")).toHaveLength(1);
    const updated = agents().updateMemoryEntry(created.id, saved.id, { content: "edited" });
    expect(updated.content).toBe("edited");
    agents().deleteMemoryEntry(created.id, saved.id);
    expect(agents().listMemoryEntries(created.id).map((e) => e.id)).not.toContain(saved.id);

    await expect(agents().getMemory("ghost")).rejects.toThrow('Agent "ghost" not found');
    expect(() => agents().listMemoryEntries("ghost")).toThrow('Agent "ghost" not found');
  });
});

describe("AgentsService — events", () => {
  let opened: OpenedProject;
  const entries: LogEntry[] = [];

  beforeEach(async () => {
    entries.length = 0;
    const root = await createTempProject();
    const host = await createAgentHost({ logger: createRecordingLogger(entries) });
    opened = { root, host, handle: await openProject(host.ctx, { projectRoot: root, storage: makeStorage(root) }) };
  });

  afterEach(async () => {
    await closeProject(opened);
  });

  const agents = () => opened.handle.agents;

  it("dispatches agent/created and agent/updated as observations scoped to the project", async () => {
    const seen: string[] = [];
    const unwrap = (value: object): object => {
      const inner = Reflect.get(value, symbols.original);
      return inner === undefined ? value : unwrap(inner);
    };
    opened.handle.ctx.on("agent/created", function (this: unknown, profile: AgentProfile) {
      seen.push(`created:${profile.name}:${unwrap(this as object) === unwrap(opened.handle.project)}`);
    });
    opened.handle.ctx.on("agent/updated", (profile: AgentProfile) => seen.push(`updated:${profile.name}`));

    await agents().create("world-builder", VALID_PROFILE);
    await agents().update(agents().list()[0].id, VALID_PROFILE.replace("World Builder", "Lore Keeper"));

    expect(seen).toEqual(["created:World Builder:true", "updated:Lore Keeper"]);
  });

  it("forwards session store changes as session/updated", async () => {
    const seen: Array<{ agentId: string; sessionId: string; action: string }> = [];
    opened.handle.ctx.on("session/updated", (change) => seen.push(change));
    const created = await agents().create("world-builder", VALID_PROFILE);

    const sessionId = agents().get(created.id)!.sessions.createSession("Test");

    expect(seen).toEqual([{ agentId: created.id, sessionId, action: "created" }]);
  });

  it("updateMcp broadcasts agent/config-changed after agent/updated", async () => {
    const seen: string[] = [];
    opened.handle.ctx.on("agent/updated", () => seen.push("updated"));
    opened.handle.ctx.on("agent/config-changed", (agentId, kind) => {
      seen.push(`config:${kind}:${agentId}`);
    });
    const created = await agents().create("world-builder", VALID_PROFILE);

    await agents().updateMcp(created.id, { servers: [] });

    expect(seen).toEqual(["updated", `config:mcp:${created.id}`]);
  });

  it("awaits agent/deleted listeners, isolates their failures and logs them as warn", async () => {
    const created = await agents().create("world-builder", VALID_PROFILE);
    const seen: string[] = [];
    let finished = false;
    opened.handle.ctx.on("agent/deleted", async (agentId) => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      seen.push(`slow:${agentId}`);
      finished = true;
    });
    opened.handle.ctx.on("agent/deleted", () => {
      throw new Error("listener boom");
    });

    const deleting = agents().delete(created.id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(finished).toBe(false);
    await deleting;

    expect(finished).toBe(true);
    expect(seen).toEqual([`slow:${created.id}`]);
    expect(entries.some((entry) => entry.level === "warn" && entry.text.includes("listener boom"))).toBe(true);
    expect(entries.some((entry) => entry.level === "error" && entry.text.includes("listener boom"))).toBe(false);
  });

  it("broadcasts agent/deleted while the agent is still readable and observes agent/delete-completed once it is gone", async () => {
    const created = await agents().create("world-builder", VALID_PROFILE);
    const unwrap = (value: object): object => {
      const inner = Reflect.get(value, symbols.original);
      return inner === undefined ? value : unwrap(inner);
    };
    const seen: string[] = [];
    const snapshot = (label: string, self: unknown, agentId: string): void => {
      seen.push(
        `${label}:${agentId === created.id}:${agents().get(created.id) !== undefined}:${unwrap(self as object) === unwrap(opened.handle.project)}`,
      );
    };
    opened.handle.ctx.on("agent/deleted", function (this: unknown, agentId: string) {
      snapshot("deleted", this, agentId);
    });
    opened.handle.ctx.on("agent/delete-completed", function (this: unknown, agentId: string) {
      snapshot("completed", this, agentId);
    });

    const deleting = agents().delete(created.id);
    expect(seen).toEqual([]);
    await expect(deleting).resolves.toBeUndefined();

    expect(seen).toEqual(["deleted:true:true:true", "completed:true:false:true"]);
    expect(agents().list().some((agent) => agent.id === created.id)).toBe(false);
    expect(pathExists(opened.root, path.posix.dirname(created.filePath))).toBe(false);
  });

  it("agent/delete-completed is an observation: a failing listener is logged as error and the deletion stands", async () => {
    const created = await agents().create("world-builder", VALID_PROFILE);
    const other = await agents().create("lore-keeper", VALID_PROFILE.replace("World Builder", "Lore Keeper"));
    opened.handle.ctx.on("agent/delete-completed", () => {
      throw new Error("completed observer boom");
    });

    await expect(agents().delete(created.id)).resolves.toBeUndefined();

    expect(agents().get(created.id)).toBeUndefined();
    expect(agents().get(other.id)).toBeDefined();
    await vi.waitFor(() =>
      expect(entries.some((entry) => entry.level === "error" && entry.text.includes("completed observer boom"))).toBe(true),
    );
    expect(entries.some((entry) => entry.level === "warn" && entry.text.includes("completed observer boom"))).toBe(false);
  });

  it("logs failing observation listeners as error without breaking the caller", async () => {
    opened.handle.ctx.on("agent/created", () => {
      throw new Error("observer boom");
    });

    const created = await agents().create("world-builder", VALID_PROFILE);

    expect(created.name).toBe("World Builder");
    await vi.waitFor(() =>
      expect(entries.some((entry) => entry.level === "error" && entry.text.includes("observer boom"))).toBe(true),
    );
  });

  it("keeps events inside the project that dispatched them", async () => {
    const otherRoot = await createTempProject();
    const other = await openProject(opened.host.ctx, { projectRoot: otherRoot, storage: makeStorage(otherRoot) });
    const mine: string[] = [];
    const theirs: string[] = [];
    opened.handle.ctx.on("agent/created", (profile) => mine.push(profile.name));
    other.ctx.on("agent/created", (profile) => theirs.push(profile.name));
    try {
      await other.agents.create("other-agent", VALID_PROFILE.replace("World Builder", "Other Agent"));
      await agents().create("world-builder", VALID_PROFILE);

      expect(theirs).toEqual(["Other Agent"]);
      expect(mine).toEqual(["World Builder"]);
    } finally {
      await other.fiber.dispose();
      await fs.promises.rm(otherRoot, { recursive: true, force: true });
    }
  });

  it("closes every agent store when the project is disposed", async () => {
    const created = await agents().create("world-builder", VALID_PROFILE);
    const store = agents().get(created.id)!;
    const sessionStore = store.sessions;
    const memoryStore = store.memory;
    const sessionClose = vi.spyOn(sessionStore, "close");
    const memoryClose = vi.spyOn(memoryStore, "close");

    await opened.handle.fiber.dispose();

    expect(sessionClose).toHaveBeenCalledTimes(1);
    expect(memoryClose).toHaveBeenCalledTimes(1);
    expect(opened.handle.fiber.state).toBe(FIBER_STATE_CODE.DISPOSED);
  });
});
