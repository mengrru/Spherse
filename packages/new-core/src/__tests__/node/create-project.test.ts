import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { afterEach, describe, expect, it } from "vitest";
import { FIBER_STATE_CODE, type Component } from "../../cordis.js";
import { createAgentHost, type AgentHost } from "../../host/create-agent-host.js";
import { installSkillZip } from "../../node/node-skill-install.js";
import { createProject } from "../../node/create-project.js";
import { FileWriteMutex } from "../../utils/file-write-mutex.js";
import { ConflictError, ValidationError } from "../../errors.js";

const PROFILE = `---
name: Writer
tools:
  - read_file
---

You write.`;

describe("createProject", () => {
  let projectRoot: string;
  let host: AgentHost;
  const disposers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const dispose of disposers.reverse()) await dispose();
    disposers.length = 0;
    if (host) await host.dispose();
    if (projectRoot) fs.rmSync(projectRoot, { recursive: true, force: true });
  });

  const create = async (options: Parameters<typeof createProject>[1]) => {
    const handle = await createProject(host.ctx, options);
    disposers.push(handle.fiber.dispose);
    return handle;
  };

  it("assembles the builtin plugins by default, so a whitelisted session gets builtin tools including run_command", async () => {
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wb-create-project-"));
    host = await createAgentHost();

    const handle = await create({ projectRoot, projectName: "Defaults" });
    const profile = await handle.agents.create(
      "worker",
      "---\nname: Worker\ntools:\n  - read_file\n  - run_command\n  - manage_trigger\n  - memory_recall\n---\n\nYou work.",
    );
    const sessionId = await handle.sessions.createSession(profile.id);

    expect(handle.fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
    expect(handle.sessions.getTurnContext(sessionId).tools.map((tool) => tool.name).sort()).toEqual([
      "manage_trigger",
      "read_file",
      "run_command",
    ]);
    expect(handle.sessions.getTurnContext(sessionId).systemPrompt).toContain("<skill-catalog>");
  });

  it("exports createProject through the node entry", async () => {
    const entry = await import("../../node/index.js");
    expect(entry.createProject).toBe(createProject);
  });

  it("opens a project with the Node storage and sqlite stores under the agent dir", async () => {
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wb-create-project-"));
    host = await createAgentHost();
    const handle = await create({ projectRoot, projectName: "Node" });

    expect(handle.project.isNewProject).toBe(true);
    expect(handle.project.config.get().name).toBe("Node");

    const agent = await handle.agents.create("writer", PROFILE);
    const agentDir = path.join(projectRoot, ".spherse", "agents", agent.slug);
    expect(agent.filePath).toBe(`.spherse/agents/${agent.slug}/profile.md`);
    const store = handle.agents.get(agent.id)!.sessions;
    const sessionId = store.createSession("first");
    expect(store.getSession(sessionId)!.title).toBe("first");
    expect(fs.existsSync(path.join(agentDir, "sessions.db"))).toBe(true);
    expect(handle.agents.listMemoryEntries(agent.id)).toEqual([]);
    expect(fs.existsSync(path.join(agentDir, "memory", "memory.db"))).toBe(true);

    await handle.project.writeFile("notes.txt", "hi");
    expect(fs.readFileSync(path.join(projectRoot, "notes.txt"), "utf-8")).toBe("hi");
  });

  it("accepts runConfig and plugins", async () => {
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wb-create-project-"));
    host = await createAgentHost();
    const order: string[] = [];
    const plugins: Component[] = [
      { name: "first", apply: () => void order.push("first") },
      { name: "second", apply: () => void order.push("second") },
    ];

    const handle = await create({
      projectRoot,
      runConfig: { defaultModel: "openai/gpt-5", thinkingLevel: "low" },
      plugins,
    });

    expect(order).toEqual(["first", "second"]);
    expect(handle.fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
  });

  it("resolves an existing project without re-running presets", async () => {
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wb-create-project-"));
    host = await createAgentHost();
    const first = await create({ projectRoot, projectName: "Node" });
    await first.agents.create("writer", PROFILE);
    await first.fiber.dispose();

    const second = await create({ projectRoot });

    expect(second.project.isNewProject).toBe(false);
    expect(second.agents.list().map((a) => a.name)).toContain("Writer");
  });
});

describe("installSkillZip (node)", () => {
  let projectRoot: string;

  afterEach(() => {
    if (projectRoot) fs.rmSync(projectRoot, { recursive: true, force: true });
  });

  const buildZip = (folder: string): string => {
    const zip = new AdmZip();
    zip.addFile(`${folder}/`, Buffer.alloc(0));
    zip.addFile(
      `${folder}/SKILL.md`,
      Buffer.from(`---\nname: ${folder}\ndescription: A zipped skill\n---\n\nDo the thing.\n`),
    );
    const zipPath = path.join(projectRoot, `${folder}.zip`);
    zip.writeZip(zipPath);
    return zipPath;
  };

  it("installs into <projectRoot>/<relSkillDir> and takes the relative dir as mutex key", async () => {
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wb-skill-zip-"));
    const zipPath = buildZip("zipped");
    const mutex = new FileWriteMutex();
    let release!: () => void;
    const holding = mutex.run(".spherse/skills/zipped", () => new Promise<void>((resolve) => (release = resolve)));
    const installing = installSkillZip(zipPath, projectRoot, ".spherse/skills", mutex);

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fs.existsSync(path.join(projectRoot, ".spherse", "skills", "zipped"))).toBe(false);

    release();
    await holding;
    await expect(installing).resolves.toBe("zipped");
    expect(fs.existsSync(path.join(projectRoot, ".spherse", "skills", "zipped", "SKILL.md"))).toBe(true);
  });

  it("rejects a zip-slip entry without extracting anything", async () => {
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wb-skill-zip-"));
    const zip = new AdmZip();
    zip.addFile("evil/", Buffer.alloc(0));
    zip.addFile("evil/SKILL.md", Buffer.from("---\nname: evil\ndescription: Evil\n---\nBody."));
    zip.addFile("evil/../../../escape.txt", Buffer.from("evil"));
    const zipPath = path.join(projectRoot, "evil.zip");
    zip.writeZip(zipPath);

    await expect(installSkillZip(zipPath, projectRoot, ".spherse/skills", new FileWriteMutex())).rejects.toThrow(
      ValidationError,
    );
    expect(fs.existsSync(path.join(projectRoot, "escape.txt"))).toBe(false);
    expect(fs.existsSync(path.join(projectRoot, ".spherse", "skills", "evil"))).toBe(false);
  });

  it("throws ConflictError when the skill exists and overwrite is not requested", async () => {
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wb-skill-zip-"));
    const zipPath = buildZip("dup");
    fs.mkdirSync(path.join(projectRoot, ".spherse", "skills", "dup"), { recursive: true });

    await expect(installSkillZip(zipPath, projectRoot, ".spherse/skills", new FileWriteMutex())).rejects.toBeInstanceOf(
      ConflictError,
    );
  });
});
