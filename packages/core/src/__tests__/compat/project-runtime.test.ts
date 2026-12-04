import { afterEach, describe, expect, it, vi } from "vitest";
import { FIBER_STATE_CODE } from "../../cordis.js";
import { createProjectRuntime, type ProjectRuntime } from "../../compat/project-runtime.js";
import { ProjectManager } from "../../compat/project-manager.js";
import { DataService } from "../../plugins/data/data-service.js";
import { TriggerService } from "../../plugins/trigger/trigger-service.js";
import { NotFoundError, ValidationError } from "../../errors.js";
import { memoryService } from "../plugins/memory/memory-helpers.js";
import {
  closeProject,
  openTempProject,
  readFile,
  type OpenedProject,
} from "../helpers.js";
import { rawService, stubModels, type ModelStubs } from "../host/sessions-helpers.js";

const PROFILE = "---\nname: Compat Agent\n---\n\ncompat body";

describe("compat facade — ProjectManager delegation", () => {
  let opened: OpenedProject;
  let runtime: ProjectRuntime;
  let pm: ProjectManager;
  let agentId: string;

  afterEach(async () => {
    if (opened) await closeProject(opened);
    opened = undefined!;
  });

  const boot = async (): Promise<void> => {
    opened = await openTempProject({ existing: true, projectName: "Compat" });
    runtime = createProjectRuntime(opened.handle);
    pm = runtime.projectManager;
    agentId = (await pm.createAgent("compat-agent", PROFILE)).id;
  };

  it("maps project identity, fs port and the services the runtime exposes", async () => {
    await boot();

    expect(pm).toBeInstanceOf(ProjectManager);
    expect(pm.getRootPath()).toBe(opened.root);
    expect(pm.getFsPort()).toBe(opened.handle.project.fsPort);
    expect(pm.getProjectId()).toBe("existing-1");
    expect(runtime.projectId).toBe("existing-1");
    expect(runtime.projectManager).toBe(pm);
    expect(runtime.sessionRuntime).toBe(opened.handle.sessions);
    expect(runtime.host).toBe(opened.handle.ctx);
    expect(rawService(runtime.triggerManager)).toBe(rawService(opened.handle.ctx.get("triggers") as TriggerService));
    expect(runtime.triggerManager).toBeInstanceOf(TriggerService);
    expect(runtime.dataStore).toBeInstanceOf(DataService);
    expect(runtime.pluginLoadReport).toBeUndefined();
  });

  it("regenerates the project id through the project service", async () => {
    await boot();

    await pm.regenerateProjectId("regen-42");

    expect(pm.getProjectId()).toBe("regen-42");
    expect(opened.handle.project.projectId).toBe("regen-42");
  });

  it("lists, reads, updates and deletes agents through the agents service", async () => {
    await boot();

    expect(pm.listAgents().map((a) => a.id)).toContain(agentId);
    expect(pm.getAgentProfile(agentId)?.name).toBe("Compat Agent");
    expect(await pm.getRawContent(agentId)).toContain("compat body");
    expect(await pm.getAgentTheme(agentId)).toBe("");
    await pm.saveAgentTheme(agentId, ":root { color: red; }");
    expect(await pm.getAgentTheme(agentId)).toBe(":root { color: red; }");

    const updated = await runtime.updateAgent(agentId, "---\nname: Renamed\n---\n\nnew body");
    expect(updated.name).toBe("Renamed");
    expect(pm.getAgentProfile(agentId)?.name).toBe("Renamed");

    const mcp = await runtime.updateAgentMcp(agentId, { servers: [] });
    expect(await pm.getAgentMcp(agentId)).toEqual(mcp);

    await expect(pm.getAgentMcp("nope")).rejects.toBeInstanceOf(NotFoundError);
    await expect(pm.saveAgentTheme("nope", "x")).rejects.toBeInstanceOf(NotFoundError);

    await runtime.deleteAgent(agentId);
    expect(pm.getAgentProfile(agentId)).toBeNull();
    expect(await pm.getRawContent(agentId)).toBeNull();
  });

  it("reads and writes memory through the memory service", async () => {
    await boot();

    expect(await runtime.getAgentMemory(agentId)).toEqual({ enabled: false, core: "", coreLimit: 4000 });

    const next = await runtime.updateAgentMemory(agentId, { enabled: true, core: "remember this" });
    expect(next.enabled).toBe(true);
    expect(next.core).toBe("remember this");
    expect(await pm.getAgentMemory(agentId)).toEqual(next);
    expect(pm.getAgentProfile(agentId)?.memory?.enabled).toBe(true);

    const saved = await memoryService(opened.handle).store(agentId).then((store) => store.save("a fact", ["tag"]));
    expect(await runtime.listAgentMemoryEntries(agentId)).toEqual([saved]);
    expect(await pm.listAgentMemoryEntries(agentId, "fact")).toEqual([saved]);
    expect(await runtime.updateAgentMemoryEntry(agentId, saved.id, { content: "edited" })).toMatchObject({
      id: saved.id,
      content: "edited",
    });
    expect(await pm.updateAgentMemoryEntry(agentId, saved.id, { content: "again" })).toMatchObject({ content: "again" });
    await runtime.deleteAgentMemoryEntry(agentId, saved.id);
    expect(await runtime.listAgentMemoryEntries(agentId)).toEqual([]);
    await expect(pm.deleteAgentMemoryEntry(agentId, "missing")).rejects.toBeInstanceOf(NotFoundError);

    await expect(runtime.updateAgentMemory(agentId, { core: "x".repeat(4001) })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(runtime.getAgentMemory("nope")).rejects.toBeInstanceOf(NotFoundError);
    await expect(runtime.listAgentMemoryEntries("nope")).rejects.toBeInstanceOf(NotFoundError);
    await expect(pm.updateAgentMemoryEntry("nope", "e1", { content: "x" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(pm.deleteAgentMemoryEntry("nope", "e1")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("hands the service's own errors to the caller unchanged", async () => {
    await boot();
    const memory = rawService(memoryService(opened.handle));
    const failure = new ValidationError("core memory exceeds 4000 characters");
    vi.spyOn(memory, "update").mockRejectedValue(failure);
    vi.spyOn(memory, "listEntries").mockRejectedValue(failure);
    vi.spyOn(memory, "deleteEntry").mockRejectedValue(failure);

    await expect(runtime.updateAgentMemory(agentId, { enabled: true })).rejects.toBe(failure);
    await expect(runtime.listAgentMemoryEntries(agentId)).rejects.toBe(failure);
    await expect(pm.deleteAgentMemoryEntry(agentId, "e1")).rejects.toBe(failure);
    expect(failure).toBeInstanceOf(ValidationError);
  });

  it("serves the session catalog through the sessions service", async () => {
    await boot();
    const stubs = stubModels(opened);
    try {
      const sessionId = await opened.handle.sessions.createSession(agentId, undefined, "First");
      expect(pm.getSession(agentId, sessionId)?.title).toBe("First");
      expect(pm.listSessions(agentId).map((s) => s.id)).toEqual([sessionId]);
      expect(pm.listSessionsPage(agentId, 10, 0)).toEqual({ items: [expect.any(Object)], hasMore: false });

      const project = pm.listProjectSessions(10);
      expect(project.sessions.map((s) => s.id)).toEqual([sessionId]);
      expect(project.byAgent[agentId]).toEqual({ hasMore: false, loaded: 1 });

      expect(pm.renameSession(agentId, sessionId, "  Renamed  ").title).toBe("Renamed");
      expect(pm.getSession(agentId, sessionId)?.title).toBe("Renamed");
      expect(() => pm.renameSession(agentId, sessionId, "   ")).toThrow(ValidationError);
      expect(() => pm.renameSession("nope", sessionId, "x")).toThrow(NotFoundError);
      expect(() => pm.renameSession(agentId, "missing", "x")).toThrow(NotFoundError);

      expect(pm.getSessionHistory(agentId, sessionId)).toEqual([]);
      expect(pm.getRecentSessionHistory(agentId, sessionId, 20)).toEqual({
        entries: [],
        hasMore: false,
        oldestId: null,
      });
      expect(pm.searchProjectMessages("nothing", 10)).toEqual([]);
      expect(pm.getSession("nope", sessionId)).toBeNull();
      expect(pm.listSessions("nope")).toEqual([]);
    } finally {
      stubs.restore();
    }
  });

  it("gets and sets project settings through the project service", async () => {
    await boot();

    expect(pm.getAiAccessSettings()).toEqual({ deniedPaths: [] });
    expect(await pm.updateAiAccessSettings(["secrets/**"])).toEqual({ deniedPaths: ["secrets/**"] });
    expect(pm.getAiAccessSettings()).toEqual({ deniedPaths: ["secrets/**"] });

    expect(pm.getWelcomePageSettings()).toEqual({ path: null });
    expect(await pm.updateWelcomePageSettings("welcome.html")).toEqual({ path: "welcome.html" });
    expect(pm.getWelcomePageSettings()).toEqual({ path: "welcome.html" });

    expect(pm.getSidePanelSettings()).toEqual({ path: null });
    expect(await pm.updateSidePanelSettings("side.html")).toEqual({ path: "side.html" });
    expect(pm.getSidePanelSettings()).toEqual({ path: "side.html" });
  });

  it("writes files through the project write facade and reads them back", async () => {
    await boot();

    await pm.writeFile("notes/a.txt", "hello");
    expect(await readFile(opened.root, "notes/a.txt")).toBe("hello");
    await expect(pm.writeFile(".spherse/project.yaml", "x")).rejects.toBeInstanceOf(Error);

    await pm.writeBinaryFile("notes/b.bin", new Uint8Array([1, 2, 3]));
    expect([...(await pm.getFsPort().readBinaryFile("notes/b.bin"))]).toEqual([1, 2, 3]);

    await pm.createEntry("notes/dir", "mkdir");
    await pm.createEntry("notes/c.txt", "touch");
    await expect(pm.createEntry("notes/c.txt", "touch")).rejects.toBeInstanceOf(Error);

    await pm.copyFileWithin("notes/a.txt", "notes/a-copy.txt");
    expect(await readFile(opened.root, "notes/a-copy.txt")).toBe("hello");

    await pm.renamePath("notes/a-copy.txt", "notes/a-renamed.txt");
    expect(await readFile(opened.root, "notes/a-renamed.txt")).toBe("hello");

    await pm.deletePath("notes/a-renamed.txt");
    await pm.deletePath("notes/never-existed");
    await pm.deletePath("notes/dir");
    expect(await pm.getFsPort().stat("notes/a-renamed.txt")).toBeNull();
    expect(await pm.getFsPort().stat("notes/dir")).toBeNull();

    expect(await pm.readIndex()).toBe("");
    await pm.updateIndex("# index");
    expect(await pm.readIndex()).toBe("# index");
    await pm.appendChangelog({ agent: "a1", action: "create", target: "t", description: "d" });
    expect(await readFile(opened.root, "CHANGELOG.md")).toMatch(/a1 \/ create \/ `t` — d/);
  });

  it("lists project skills through the project skill store", async () => {
    await boot();

    const skills = await pm.listSkills();
    expect(skills.length).toBeGreaterThan(0);
    const skill = await pm.createSkill("compat-skill", "A compat skill", "Do compat things.");
    expect(skill.name).toBe("compat-skill");
    expect((await pm.getSkill("compat-skill"))?.description).toBe("A compat skill");
    expect((await pm.listSkills()).map((s) => s.name)).toContain("compat-skill");
  });
});

describe("compat facade — change subscriptions", () => {
  let opened: OpenedProject;
  let stubs: ModelStubs;
  let runtime: ProjectRuntime;
  let pm: ProjectManager;
  let agentId: string;

  const boot = async (): Promise<void> => {
    opened = await openTempProject({ existing: true });
    stubs = stubModels(opened);
    runtime = createProjectRuntime(opened.handle);
    pm = runtime.projectManager;
    agentId = (await opened.handle.agents.create("compat-agent", PROFILE)).id;
  };

  afterEach(async () => {
    if (opened) {
      stubs.restore();
      await closeProject(opened);
    }
    opened = undefined!;
  });

  it("onAgentChange receives the old payload shape for created / updated / deleted", async () => {
    await boot();
    const seen: Array<{ agentId: string; action: string }> = [];
    pm.onAgentChange((payload) => seen.push(payload));

    const created = await pm.createAgent("other", "---\nname: Other\n---\n\nbody");
    await runtime.updateAgent(agentId, "---\nname: Updated\n---\n\nbody");
    await runtime.updateAgentMcp(agentId, { servers: [] });
    await runtime.deleteAgent(created.id);

    await vi.waitFor(() => expect(seen.length).toBe(4));
    expect(seen).toEqual([
      { agentId: created.id, action: "created" },
      { agentId, action: "updated" },
      { agentId, action: "updated" },
      { agentId: created.id, action: "deleted" },
    ]);
  });

  it("onAgentChange reports deleted only once the agent is gone, while agent/deleted still arrives before the data is removed", async () => {
    await boot();
    const seen: Array<{ agentId: string; action: string }> = [];
    const listedAtDelivery: boolean[] = [];
    pm.onAgentChange((payload) => {
      seen.push(payload);
      listedAtDelivery.push(pm.listAgents().some((agent) => agent.id === payload.agentId));
    });
    const readableAtBroadcast: boolean[] = [];
    opened.handle.ctx.on("agent/deleted", (id: string) => {
      readableAtBroadcast.push(pm.getAgentProfile(id) !== null);
    });

    await runtime.deleteAgent(agentId);

    expect(seen).toEqual([{ agentId, action: "deleted" }]);
    expect(listedAtDelivery).toEqual([false]);
    expect(readableAtBroadcast).toEqual([true]);
    expect(pm.getAgentProfile(agentId)).toBeNull();
    expect(pm.listAgents()).toEqual([]);
  });

  it("offAgentChange stops delivery by handler identity", async () => {
    await boot();
    const first: unknown[] = [];
    const second: unknown[] = [];
    const listener = (payload: unknown): void => void first.push(payload);
    pm.onAgentChange(listener);
    pm.onAgentChange((payload) => second.push(payload));

    await runtime.updateAgent(agentId, "---\nname: Once\n---\n\nbody");
    await vi.waitFor(() => expect(first.length).toBe(1));

    pm.offAgentChange(listener);
    pm.offAgentChange(listener);
    await runtime.updateAgent(agentId, "---\nname: Twice\n---\n\nbody");
    await vi.waitFor(() => expect(second.length).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(first.length).toBe(1);
    expect(second.length).toBe(2);
  });

  it("re-subscribing the same handler does not double-deliver", async () => {
    await boot();
    const seen: unknown[] = [];
    const listener = (payload: unknown): void => void seen.push(payload);
    pm.onAgentChange(listener);
    pm.onAgentChange(listener);

    await runtime.updateAgent(agentId, "---\nname: Dup\n---\n\nbody");
    await vi.waitFor(() => expect(seen.length).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(seen.length).toBe(1);
  });

  it("onSessionChange receives the store payload on rename / create / archive", async () => {
    await boot();
    const seen: Array<{ agentId: string; sessionId: string; action: string }> = [];
    const listener = (payload: { agentId: string; sessionId: string; action: string }): void => void seen.push(payload);
    pm.onSessionChange(listener);

    const sessionId = await opened.handle.sessions.createSession(agentId, undefined, "Title");
    expect(await pm.renameSession(agentId, sessionId, "Renamed")).toMatchObject({ title: "Renamed" });

    await vi.waitFor(() => expect(seen.length).toBe(2));
    expect(seen).toEqual([
      { agentId, sessionId, action: "created" },
      { agentId, sessionId, action: "updated" },
    ]);

    pm.offSessionChange(listener);
    pm.renameSession(agentId, sessionId, "Silent");
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(seen.length).toBe(2);
  });

  it("returns silently and never delivers once the project is shut down", async () => {
    await boot();
    const seen: unknown[] = [];
    await runtime.shutdown();

    expect(() => pm.onAgentChange((payload) => seen.push(payload))).not.toThrow();
    expect(() => pm.onSessionChange((payload) => seen.push(payload))).not.toThrow();
    expect(() => pm.offAgentChange(() => {})).not.toThrow();

    await expect(opened.handle.agents.update(agentId, "---\nname: Late\n---\n\nbody")).rejects.toThrow();
    expect(seen).toEqual([]);
  });
});

describe("compat facade — ProjectRuntime lifecycle", () => {
  let opened: OpenedProject;
  let stubs: ModelStubs;
  let runtime: ProjectRuntime;

  afterEach(async () => {
    if (opened) {
      stubs.restore();
      await closeProject(opened);
    }
    opened = undefined!;
  });

  const boot = async (): Promise<{ agentId: string }> => {
    opened = await openTempProject({ existing: true });
    stubs = stubModels(opened);
    runtime = createProjectRuntime(opened.handle);
    return { agentId: (await opened.handle.agents.create("compat-agent", PROFILE)).id };
  };

  it("deleteSession archives the record and removes the runner", async () => {
    const { agentId } = await boot();
    const sessionId = await opened.handle.sessions.createSession(agentId);
    expect(opened.handle.sessions.hasActiveSession(sessionId)).toBe(true);

    const deleting = vi.spyOn(rawService(opened.handle.sessions), "delete");
    const draining = vi.spyOn(opened.handle.sessions, "destroySession");
    runtime.deleteSession(agentId, sessionId);

    expect(deleting).toHaveBeenCalledWith(agentId, sessionId);
    expect(draining).toHaveBeenCalledWith(sessionId);
    expect(opened.handle.sessions.hasActiveSession(sessionId)).toBe(false);
    expect(runtime.projectManager.getSession(agentId, sessionId)?.status).toBe("archived");
    await vi.waitFor(() => expect(sessionFiberGone(opened, sessionId)).toBe(true));
  });

  it("deleteSession is a no-op for an unknown agent or an archived session", async () => {
    const { agentId } = await boot();
    const destroy = vi.spyOn(opened.handle.sessions, "destroySession");

    expect(() => runtime.deleteSession("nope", "s")).not.toThrow();
    runtime.deleteSession(agentId, "missing");
    expect(runtime.projectManager.deleteSession(agentId, "missing")).toBeUndefined();
    expect(runtime.projectManager.getSession(agentId, "missing")).toBeNull();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(destroy).toHaveBeenCalledWith("missing");
  });

  it("shutdown disposes the project fiber, is idempotent and keeps the timer shim callable", async () => {
    await boot();

    expect(() => runtime.timerService.stop()).not.toThrow();
    expect(runtime.timerService.stop()).toBeUndefined();
    expect(opened.handle.fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);

    await runtime.shutdown();
    await runtime.shutdown();

    expect(opened.handle.fiber.state).toBe(FIBER_STATE_CODE.DISPOSED);
    expect(() => runtime.timerService.stop()).not.toThrow();
    expect(runtime.projectManager.listAgents()).toEqual([]);
    expect(() => runtime.projectManager.getProjectId()).toThrow("Project is not open");
    expect(runtime.dataStore).toBeUndefined();
    expect(() => runtime.triggerManager).toThrow();
  });

  it("throws when the triggers service is absent", async () => {
    opened = await openTempProject({ existing: true, plugins: [] });
    try {
      runtime = createProjectRuntime(opened.handle);
      expect(runtime.dataStore).toBeUndefined();
      expect(() => runtime.triggerManager).toThrow("trigger capability is not registered");
    } finally {
      await closeProject(opened);
    }
  });

  it("rejects every memory call with a clear error while the memory plugin is absent", async () => {
    opened = await openTempProject({ existing: true, plugins: [] });
    try {
      runtime = createProjectRuntime(opened.handle);
      const pm = runtime.projectManager;
      const agentId = (await pm.createAgent("compat-agent", PROFILE)).id;

      const calls = [
        () => runtime.getAgentMemory(agentId),
        () => runtime.updateAgentMemory(agentId, { enabled: true, core: "x" }),
        () => runtime.listAgentMemoryEntries(agentId, "x"),
        () => runtime.updateAgentMemoryEntry(agentId, "e1", { content: "x" }),
        () => runtime.deleteAgentMemoryEntry(agentId, "e1"),
        () => pm.getAgentMemory(agentId),
        () => pm.updateAgentMemory(agentId, { enabled: true, core: "x" }),
        () => pm.listAgentMemoryEntries(agentId, "x"),
        () => pm.updateAgentMemoryEntry(agentId, "e1", { content: "x" }),
        () => pm.deleteAgentMemoryEntry(agentId, "e1"),
      ];
      for (const call of calls) {
        await expect(call()).rejects.toThrow("memory capability is not registered");
      }
      expect(pm.getAgentProfile(agentId)?.memory).toBeUndefined();
    } finally {
      await closeProject(opened);
    }
  });
});

function sessionFiberGone(opened: OpenedProject, sessionId: string): boolean {
  return ![...opened.host.ctx.registry.values()].some(
    (runtime) => runtime.name === "session" && [...runtime.fibers].some((fiber) => fiber.config?.sessionId === sessionId),
  );
}
