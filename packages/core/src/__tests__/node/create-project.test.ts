import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { afterEach, describe, expect, it } from "vitest";
import { FIBER_STATE_CODE, type Component, type Context } from "../../cordis.js";
import { createAgentHost, type AgentHost } from "../../host/create-agent-host.js";
import { BUILTIN_PROJECT_PLUGINS } from "../../host/open-project.js";
import { installSkillZip } from "../../node/node-skill-install.js";
import { createProject } from "../../node/create-project.js";
import { runCommandPlugin } from "../../node/run-command-plugin.js";
import { FileWriteMutex } from "../../utils/file-write-mutex.js";
import { ConflictError, ValidationError } from "../../errors.js";
import { createRecordingLogger, type LogEntry } from "../helpers.js";
import { memoryService } from "../plugins/memory/memory-helpers.js";
import { assistantMessage, stubModels, toolCallMessage } from "../host/sessions-helpers.js";
import { setRawEntryName } from "../zip-helpers.js";

const PROFILE = `---
name: Writer
tools:
  - read_file
---

You write.`;

const registeredNames = (ctx: Context): string[] =>
  [...ctx.registry.values()].map((runtime) => runtime.name ?? "");

const warningsOf = (entries: readonly LogEntry[]): string[] =>
  entries.filter((entry) => entry.level === "warn").map((entry) => entry.text);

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
    expect(await memoryService(handle).listEntries(agent.id)).toEqual([]);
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

describe("createProject — external plugins", () => {
  let projectRoot: string;
  let host: AgentHost;
  const disposers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const dispose of disposers.reverse()) await dispose();
    disposers.length = 0;
    if (host) await host.dispose();
    if (projectRoot) fs.rmSync(projectRoot, { recursive: true, force: true });
  });

  const setup = async (entries: LogEntry[] = []): Promise<void> => {
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wb-external-plugins-"));
    host = await createAgentHost({ logger: createRecordingLogger(entries) });
  };

  const writePlugin = (dir: string, files: Record<string, string>): void => {
    const pluginDir = path.join(projectRoot, ".spherse", "plugins", dir);
    fs.mkdirSync(pluginDir, { recursive: true });
    for (const [file, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(pluginDir, file), content);
    }
  };

  const manifest = (name: string, main = "index.mjs"): string =>
    JSON.stringify({ name, version: "1.0.0", main });

  const HELLO_PLUGIN = `export default {
  name: "hello-plugin",
  inject: ["project"],
  apply(ctx) {
    ctx.on("agent/tools", (_scope, tools) => {
      tools.push({
        name: "hello_world",
        label: "Hello World",
        description: "Says hello from an external plugin",
        parameters: { type: "object", properties: {} },
        async execute() {
          return { content: [{ type: "text", text: "hello from plugin" }], details: {} };
        },
      });
    });
  },
};
`;

  const PROFILE_WITH_PLUGIN_TOOL = `---
name: Writer
tools:
  - read_file
  - hello_world
---

You write.`;

  const create = async (options: Parameters<typeof createProject>[1]) => {
    const handle = await createProject(host.ctx, options);
    disposers.push(handle.fiber.dispose);
    return handle;
  };

  const trackActivations = (): string[] => {
    const activations: string[] = [];
    host.ctx.on("internal/status", (fiber, previous) => {
      if (previous !== FIBER_STATE_CODE.ACTIVE && fiber.state === FIBER_STATE_CODE.ACTIVE) {
        activations.push(fiber.name);
      }
    });
    return activations;
  };

  it("registers an external plugin after the builtin ones and exposes the load report", async () => {
    await setup();
    writePlugin("hello", { "manifest.json": manifest("hello"), "index.mjs": HELLO_PLUGIN });
    const activations = trackActivations();

    const handle = await create({ projectRoot, projectName: "Externals" });

    expect(handle.pluginLoadReport).toEqual({ loaded: ["hello"], skipped: [] });
    expect(registeredNames(host.ctx)).toEqual(
      expect.arrayContaining(["run-command", ...BUILTIN_PROJECT_PLUGINS.map((p) => p.name), "hello-plugin"]),
    );
    expect(activations.indexOf("run-command")).toBeLessThan(activations.indexOf("hello-plugin"));
    expect(activations.indexOf("hello-plugin")).toBeLessThan(activations.indexOf("project"));
    expect(handle.fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
  });

  it("contributes the external plugin's tool to a session and runs it in a turn", async () => {
    await setup();
    writePlugin("hello", { "manifest.json": manifest("hello"), "index.mjs": HELLO_PLUGIN });
    const handle = await create({
      projectRoot,
      projectName: "Externals",
      runConfig: { defaultModel: "openai/gpt-4o" },
    });
    const stubs = stubModels({ root: projectRoot, host, handle });
    try {
      const profile = await handle.agents.create("writer", PROFILE_WITH_PLUGIN_TOOL);
      const sessionId = await handle.sessions.createSession(profile.id);

      expect(handle.sessions.getTurnContext(sessionId).tools.map((tool) => tool.name).sort()).toEqual([
        "hello_world",
        "read_file",
      ]);

      stubs.scripted([
        toolCallMessage([{ id: "tc-1", name: "hello_world", arguments: {} }]),
        assistantMessage("done"),
      ]);
      await handle.sessions.sendMessage(sessionId, "say hello", [], () => {});

      expect(JSON.stringify(handle.sessions.getSessionHistory(profile.id, sessionId))).toContain(
        "hello from plugin",
      );
    } finally {
      stubs.restore();
    }
  });

  it("warn-skips broken external plugins, records them and still opens the project", async () => {
    const entries: LogEntry[] = [];
    await setup(entries);
    fs.writeFileSync(path.join(projectRoot, "outside.mjs"), HELLO_PLUGIN);
    writePlugin("no-manifest", { "index.mjs": HELLO_PLUGIN });
    writePlugin("escape", { "manifest.json": manifest("escape", "../../outside.mjs") });
    writePlugin("not-allowed", {
      "manifest.json": manifest("not-allowed"),
      "index.mjs": "export default { name: 'not-allowed', inject: ['nope'], apply() {} };\n",
    });
    writePlugin("shadow", {
      "manifest.json": manifest("shadow"),
      "index.mjs": "export default { name: 'fs', apply() {} };\n",
    });

    const handle = await create({ projectRoot, projectName: "Skips" });

    expect(handle.fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
    expect(handle.pluginLoadReport).toEqual({
      loaded: [],
      skipped: [
        { dir: "escape", stage: "path-escape", error: expect.any(Error) },
        { dir: "no-manifest", stage: "manifest", error: expect.any(Error) },
        { dir: "not-allowed", stage: "allowlist", error: expect.any(Error) },
        { dir: "shadow", stage: "name-conflict", error: expect.any(Error) },
      ],
    });
    const skipped = warningsOf(entries).filter((text) => text.includes("external plugin skipped"));
    expect(skipped).toHaveLength(4);
    expect(skipped.some((text) => text.includes('"plugin":"escape"') && text.includes('"stage":"path-escape"'))).toBe(
      true,
    );
    expect(registeredNames(host.ctx)).not.toContain("not-allowed");
  });

  it("fails the project assembly with the plugin's own error when an external plugin cannot start", async () => {
    await setup();
    writePlugin("boom", {
      "manifest.json": manifest("boom"),
      "index.mjs": `export default {
  name: "boom-plugin",
  async apply() {
    throw new Error("external boom");
  },
};
`,
    });

    await expect(createProject(host.ctx, { projectRoot, projectName: "Boom" })).rejects.toThrow("external boom");
    expect(registeredNames(host.ctx)).toEqual(["agent-host", "ModelsService"]);

    fs.rmSync(path.join(projectRoot, ".spherse", "plugins", "boom"), { recursive: true, force: true });
    const handle = await create({ projectRoot, projectName: "Boom" });
    expect(handle.fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
    expect(handle.pluginLoadReport).toEqual({ loaded: [], skipped: [] });
  });

  it("hands a plugin function the Node builtin list and appends externals after whatever it returns", async () => {
    await setup();
    writePlugin("hello", { "manifest.json": manifest("hello"), "index.mjs": HELLO_PLUGIN });
    const seen: unknown[][] = [];
    const activations = trackActivations();

    const handle = await create({
      projectRoot,
      plugins: (builtin) => {
        seen.push([...builtin]);
        return [{ name: "custom", apply: () => undefined }];
      },
    });

    expect(seen).toEqual([[runCommandPlugin, ...BUILTIN_PROJECT_PLUGINS]]);
    const names = registeredNames(host.ctx);
    expect(names).toEqual(expect.arrayContaining(["custom", "hello-plugin"]));
    expect(names).not.toContain("run-command");
    expect(names).not.toContain("fs");
    expect(activations.indexOf("custom")).toBeLessThan(activations.indexOf("hello-plugin"));
    expect(activations.indexOf("hello-plugin")).toBeLessThan(activations.indexOf("project"));
    expect(handle.pluginLoadReport).toEqual({ loaded: ["hello"], skipped: [] });
  });

  it("lets a plugin function that appends to builtin keep run_command, so a whitelisted session mounts it", async () => {
    await setup();
    const mine: Component = { name: "custom", apply: () => undefined };

    const handle = await create({
      projectRoot,
      plugins: (builtin) => [...builtin, mine],
    });
    const profile = await handle.agents.create(
      "worker",
      "---\nname: Worker\ntools:\n  - read_file\n  - run_command\n---\n\nYou work.",
    );
    const sessionId = await handle.sessions.createSession(profile.id);

    expect(handle.sessions.getTurnContext(sessionId).tools.map((tool) => tool.name).sort()).toEqual([
      "read_file",
      "run_command",
    ]);
  });

  it("lets a plugin function replace the builtin list outright", async () => {
    await setup();
    const mine: Component = { name: "custom", apply: () => undefined };

    const handle = await create({ projectRoot, plugins: () => [mine] });

    const names = registeredNames(host.ctx);
    expect(names).toContain("custom");
    expect(names).not.toContain("run-command");
    expect(names).not.toContain("fs");
    expect(handle.fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
  });

  it("uses exactly the caller's plugin array and neither scans nor imports externals", async () => {
    await setup();
    writePlugin("marker", {
      "manifest.json": manifest("marker"),
      "index.mjs": `import fs from "node:fs";
fs.writeFileSync(new URL("./imported.txt", import.meta.url), "yes");
export default { name: "marker-plugin", apply() {} };
`,
    });
    const custom: Component[] = [{ name: "custom", apply: () => undefined }];

    const handle = await create({ projectRoot, plugins: custom });

    expect(handle.pluginLoadReport).toBeUndefined();
    const names = registeredNames(host.ctx);
    expect(names).toEqual(expect.arrayContaining(["custom", "project"]));
    expect(names).not.toContain("marker-plugin");
    expect(fs.existsSync(path.join(projectRoot, ".spherse", "plugins", "marker", "imported.txt"))).toBe(false);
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

  it("rejects a `..` entry name that adm-zip normalizes into a loose top-level file", async () => {
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wb-skill-zip-"));
    const zip = new AdmZip();
    zip.addFile("evil/", Buffer.alloc(0));
    zip.addFile("evil/SKILL.md", Buffer.from("---\nname: evil\ndescription: Evil\n---\nBody."));
    zip.addFile("evil/../../../escape.txt", Buffer.from("evil"));
    const zipPath = path.join(projectRoot, "evil.zip");
    zip.writeZip(zipPath);

    await expect(installSkillZip(zipPath, projectRoot, ".spherse/skills", new FileWriteMutex())).rejects.toThrow(
      "skill package must contain a single top-level directory",
    );
    expect(fs.existsSync(path.join(projectRoot, "escape.txt"))).toBe(false);
    expect(fs.existsSync(path.join(projectRoot, ".spherse", "skills", "evil"))).toBe(false);
  });

  it("rejects an entry that escapes the extraction directory before extracting anything", async () => {
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wb-skill-zip-"));
    const zip = new AdmZip();
    zip.addFile("evil/", Buffer.alloc(0));
    zip.addFile("evil/SKILL.md", Buffer.from("---\nname: evil\ndescription: Evil\n---\nBody."));
    zip.addFile("evil/notes.txt", Buffer.from("evil"));
    setRawEntryName(zip, "evil/notes.txt", "evil/../../escape.txt");
    const zipPath = path.join(projectRoot, "evil.zip");
    zip.writeZip(zipPath);
    expect(new AdmZip(zipPath).getEntries().map((entry) => entry.entryName)).toContain("evil/../../escape.txt");

    const failure = await installSkillZip(zipPath, projectRoot, ".spherse/skills", new FileWriteMutex()).then(
      () => "resolved",
      (err: unknown) => err,
    );

    expect(failure).toBeInstanceOf(ValidationError);
    expect(failure).toHaveProperty("message", "zip entry escapes extraction directory: evil/../../escape.txt");
    expect(fs.existsSync(path.join(os.tmpdir(), "escape.txt"))).toBe(false);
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
