import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRESET_AGENTS, PRESET_SKILL_SOURCES } from "@spherse/presets";
import { FIBER_STATE_CODE } from "../../cordis.js";
import { initPresets } from "../../host/presets.js";
import { AgentsService } from "../../services/agents/agents-service.js";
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
import { openProject } from "../../host/open-project.js";
import { createAgentHost } from "../../host/create-agent-host.js";

describe("initPresets", () => {
  let opened: OpenedProject;

  beforeEach(async () => {
    opened = await openTempProject({ existing: true });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await closeProject(opened);
  });

  const run = () => initPresets(opened.handle.ctx, opened.handle.project, opened.handle.agents);

  it("creates .spherse/skills/ directory but does not copy preset skills", async () => {
    await run();

    expect(pathExists(opened.root, ".spherse/skills")).toBe(true);
    for (const skill of PRESET_SKILL_SOURCES) {
      expect(pathExists(opened.root, `.spherse/skills/${skill.dir}/SKILL.md`)).toBe(false);
    }
  });

  it("creates preset agents declared in presets.json", async () => {
    await run();

    const profiles = opened.handle.agents.list();
    expect(profiles.length).toBe(PRESET_AGENTS.length);

    for (const presetAgent of PRESET_AGENTS) {
      const profile = profiles.find((p) => p.name === presetAgent.name);
      expect(profile).toBeDefined();
      expect(profile!.slug).toMatch(new RegExp(`^${presetAgent.slugBase}-[a-f0-9]{6}$`));
      expect(profile!.systemPrompt.trim().length).toBeGreaterThan(0);
    }
  });

  it("creates the assistant preset with every tool except run_command", async () => {
    await run();

    const profile = opened.handle.agents.list().find((p) => p.name === "小助手");
    expect(profile).toBeDefined();
    expect(profile!.tools).not.toContain("run_command");
    for (const tool of profile!.tools ?? []) {
      expect(tool).not.toMatch(/^mcp__/);
      expect(tool).not.toMatch(/^memory_/);
    }
    for (const expected of [
      "read_file",
      "write_file",
      "manage_agent",
      "manage_trigger",
      "manage_project_config",
      "web_search",
      "image_search",
      "fetch_url",
      "ocr_document",
    ]) {
      expect(profile!.tools).toContain(expected);
    }
    expect(profile!.memory).toEqual({ enabled: true });
  });

  it("does not throw when called on empty project", async () => {
    await expect(run()).resolves.toBeUndefined();
  });

  it("creates each preset agent through the agents service", async () => {
    const create = vi.spyOn(AgentsService.prototype, "create");

    await run();

    expect(create).toHaveBeenCalledTimes(PRESET_AGENTS.length);
    for (const presetAgent of PRESET_AGENTS) {
      expect(create).toHaveBeenCalledWith(presetAgent.slugBase, presetAgent.content);
    }
  });
});

describe("presets during openProject", () => {
  let opened: OpenedProject | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (opened) await closeProject(opened);
    opened = undefined;
  });

  it("runs presets once for a new project and never for an existing one", async () => {
    opened = await openTempProject({ projectName: "Presets" });
    const first = opened.handle.agents.list().map((a) => a.id);
    expect(first).toHaveLength(PRESET_AGENTS.length);

    await opened.handle.fiber.dispose();
    const reopened = await openProject(opened.host.ctx, { projectRoot: opened.root, storage: makeStorage(opened.root) });
    try {
      expect(reopened.project.isNewProject).toBe(false);
      expect(reopened.agents.list().map((a) => a.id)).toEqual(first);
    } finally {
      await reopened.fiber.dispose();
    }
  });

  it("keeps opening the project when a preset agent fails, and logs a warning", async () => {
    const root = await createTempProject();
    const entries: LogEntry[] = [];
    const host = await createAgentHost({ logger: createRecordingLogger(entries) });
    const create = vi.spyOn(AgentsService.prototype, "create").mockRejectedValueOnce(new Error("preset boom"));
    const handle = await openProject(host.ctx, { projectRoot: root, projectName: "Presets", storage: makeStorage(root) });
    opened = { root, host, handle };

    expect(handle.fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
    expect(handle.project.config.get().name).toBe("Presets");
    expect(entries.some((entry) => entry.level === "warn" && entry.text.includes("preset boom"))).toBe(true);
    expect(handle.agents.list()).toHaveLength(PRESET_AGENTS.length - 1);
    create.mockRestore();
  });
});
