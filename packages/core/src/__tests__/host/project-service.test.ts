import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentHost, type AgentHost } from "../../host/create-agent-host.js";
import { openProject } from "../../host/open-project.js";
import type { Context } from "../../cordis.js";
import type { FsWatchEvent } from "../../store/fs-port.js";
import { ProjectService } from "../../services/project/project-service.js";
import { ProjectConfigStore } from "../../store/project-config.js";
import { FileWriteMutex } from "../../utils/file-write-mutex.js";
import { llmAccessPolicy, serverAccessPolicy } from "../../services/access/access-policy.js";
import { createWriteFileTool } from "../../plugins/fs/tools/write-file.js";
import {
  cleanupDir,
  closeProject,
  createTempProject,
  makeStorage,
  openTempProject,
  pathExists,
  readFile,
  useProjectService,
  writeFile,
} from "../helpers.js";

const VALID_PROFILE = `---
name: World Builder
model: gemini-2.5-pro
tools:
  - read_file
---

You are a world building assistant.`;

function createGate(): { gate: Promise<void>; release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface ServiceFixture {
  project: ProjectService;
  dispose(): Promise<void>;
}

async function openService(host: AgentHost, projectRoot: string, projectName?: string): Promise<ServiceFixture> {
  const opened = await useProjectService(host, { projectRoot, projectName, storage: makeStorage(projectRoot) });
  return { project: opened.project, dispose: opened.fiber.dispose };
}

describe("ProjectService — lifecycle", () => {
  let projectRoot: string;
  let host: AgentHost;
  const fixtures: ServiceFixture[] = [];

  beforeEach(async () => {
    projectRoot = await createTempProject();
    host = await createAgentHost();
  });

  afterEach(async () => {
    for (const fixture of fixtures.reverse()) await fixture.dispose();
    fixtures.length = 0;
    await host.dispose();
    await cleanupDir(projectRoot);
  });

  const open = async (projectName?: string) => {
    const fixture = await openService(host, projectRoot, projectName);
    fixtures.push(fixture);
    return fixture;
  };

  it("creates a project with all default files", async () => {
    const { project } = await open("TestProject");
    const config = project.config.get();
    expect(config.name).toBe("TestProject");
    expect(pathExists(projectRoot, ".spherse/project.yaml")).toBe(true);
    expect(pathExists(projectRoot, ".spherse/agents")).toBe(true);
    expect(pathExists(projectRoot, "AGENTS.md")).toBe(true);
    expect(pathExists(projectRoot, "CHANGELOG.md")).toBe(false);
    expect(project.isNewProject).toBe(true);
  });

  it("opens an existing project", async () => {
    await open("MyProject");
    const { project } = await open();
    const config = project.config.get();
    expect(config.name).toBe("MyProject");
    expect(project.isNewProject).toBe(false);
  });

  it("derives the project name from the root directory when none is given", async () => {
    const { project } = await open();
    expect(project.config.get().name).toBe(path.basename(projectRoot));
  });

  it("loads project skills from .agents/skills", async () => {
    const { project } = await open("MyProject");
    await writeFile(
      projectRoot,
      ".agents/skills/external/SKILL.md",
      "---\nname: external\ndescription: External skill\n---\nExternal instructions.",
    );

    expect(await project.skill.get("external")).toMatchObject({
      name: "external",
      instructions: "External instructions.",
      source: "project",
    });
  });

  it("creates the skeleton when project.yaml is missing instead of rejecting", async () => {
    const { project } = await open("TestProject");

    expect(project.isNewProject).toBe(true);
    expect(pathExists(projectRoot, ".spherse/project.yaml")).toBe(true);
    expect(project.config.get().name).toBe("TestProject");
  });

  it("preserves existing AGENTS.md and CHANGELOG.md on create", async () => {
    await writeFile(projectRoot, "AGENTS.md", "# user guide");
    await writeFile(projectRoot, "CHANGELOG.md", "- existing history\n");

    await open("TestProject");

    expect(await readFile(projectRoot, "AGENTS.md")).toBe("# user guide");
    expect(await readFile(projectRoot, "CHANGELOG.md")).toBe("- existing history\n");
  });

  it("rejects with the original error when project.yaml cannot be parsed", async () => {
    await writeFile(projectRoot, ".spherse/project.yaml", "id: [unclosed");

    await expect(open("TestProject")).rejects.toThrow(/not valid YAML/);
  });

  it("throws when accessing config after the project is closed", async () => {
    const { project, dispose } = await open("TestProject");
    expect(project.config).toBeInstanceOf(ProjectConfigStore);

    await dispose();

    expect(() => project.config).toThrow("Project is not open");
    expect(() => project.skill).toThrow("Project is not open");
  });

  it("returns root path", async () => {
    const { project } = await open();
    expect(project.rootPath).toBe(projectRoot);
    expect(project).toBeInstanceOf(ProjectService);
  });
});

describe("ProjectService — config delegation", () => {
  let projectRoot: string;
  let host: AgentHost;
  let project: ProjectService;
  let dispose: () => Promise<void>;

  beforeEach(async () => {
    projectRoot = await createTempProject();
    host = await createAgentHost();
    const fixture = await openService(host, projectRoot, "TestProject");
    project = fixture.project;
    dispose = fixture.dispose;
  });

  afterEach(async () => {
    await dispose();
    await host.dispose();
    await cleanupDir(projectRoot);
  });

  it("exposes config store", () => {
    expect(project.config).toBeInstanceOf(ProjectConfigStore);
    expect(project.projectId).toBeDefined();
  });

  it("reads and updates index", async () => {
    const index = await project.readIndex();
    expect(index).toContain("未命名空间");
    await project.updateIndex("# Updated Index");
    expect(await project.readIndex()).toBe("# Updated Index");
  });

  it("returns empty string when AGENTS.md is missing", async () => {
    fs.rmSync(path.join(projectRoot, "AGENTS.md"));
    expect(pathExists(projectRoot, "AGENTS.md")).toBe(false);
    expect(await project.readIndex()).toBe("");
  });

  it("regenerates the project id", async () => {
    const previous = project.projectId;
    await project.regenerateProjectId("new-id-99");
    expect(project.projectId).toBe("new-id-99");
    expect(previous).not.toBe("new-id-99");
    expect(await readFile(projectRoot, ".spherse/project.yaml")).toContain("new-id-99");
  });

  it("reads and updates the AI access settings", async () => {
    expect(project.getAiAccessSettings()).toEqual({ deniedPaths: [] });

    const result = await project.updateAiAccessSettings(["lore/private", "notes/secret.md"]);

    expect(result).toEqual({ deniedPaths: ["lore/private", "notes/secret.md"] });
    expect(project.getAiAccessSettings()).toEqual({ deniedPaths: ["lore/private", "notes/secret.md"] });
    await expect(project.updateAiAccessSettings(["AGENTS.md"])).rejects.toThrow(/Invalid AI denied path/);
    await expect(project.updateAiAccessSettings(["../secret.md"])).rejects.toThrow(/Invalid AI denied path/);
  });

  it("reads and updates the welcome page settings", async () => {
    expect(project.getWelcomePageSettings()).toEqual({ path: null });

    expect(await project.updateWelcomePageSettings("welcome.html")).toEqual({ path: "welcome.html" });
    expect(project.getWelcomePageSettings()).toEqual({ path: "welcome.html" });

    expect(await project.updateWelcomePageSettings(null)).toEqual({ path: null });
    expect(project.getWelcomePageSettings()).toEqual({ path: null });
    await expect(project.updateWelcomePageSettings(".spherse/project.yaml")).rejects.toThrow(/Invalid welcome page path/);
  });

  it("reads and updates the side panel settings", async () => {
    expect(project.getSidePanelSettings()).toEqual({ path: null });

    expect(await project.updateSidePanelSettings("panel/index.htm")).toEqual({ path: "panel/index.htm" });
    expect(project.getSidePanelSettings()).toEqual({ path: "panel/index.htm" });

    expect(await project.updateSidePanelSettings(null)).toEqual({ path: null });
    expect(project.getSidePanelSettings()).toEqual({ path: null });
    await expect(project.updateSidePanelSettings("panel.html.exe")).rejects.toThrow(/Invalid side panel path/);
  });
});

describe("ProjectService write facade policy regression", () => {
  let tmpDir: string;
  let host: AgentHost;
  let project: ProjectService;
  let dispose: () => Promise<void>;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wb-pm-write-"));
    host = await createAgentHost();
    const fixture = await openService(host, tmpDir, "Test");
    project = fixture.project;
    dispose = fixture.dispose;
  });

  afterEach(async () => {
    await dispose();
    await host.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("writeBinaryFile allows the attachments directory (C1 regression)", async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    await project.writeBinaryFile(".spherse/attachments/photo.png", bytes);
    expect(fs.existsSync(path.join(tmpDir, ".spherse/attachments/photo.png"))).toBe(true);
    expect(fs.readFileSync(path.join(tmpDir, ".spherse/attachments/photo.png"))).toEqual(bytes);
  });

  it("writeFile allows user files and the project theme", async () => {
    await project.writeFile("docs/chapter.md", "hello");
    await project.writeFile(".spherse/theme.css", "body{}");
    expect(fs.readFileSync(path.join(tmpDir, "docs/chapter.md"), "utf-8")).toBe("hello");
  });

  it("writeFile still denies engine-internal paths", async () => {
    await expect(project.writeFile(".spherse/agents/a/profile.md", "x")).rejects.toThrow(
      /not permitted/,
    );
    await expect(project.writeFile(".spherse/project.yaml", "x")).rejects.toThrow(/not permitted/);
  });

  it("writeBinaryFile still denies outside the project", async () => {
    await expect(project.writeBinaryFile("../escape.png", Buffer.from([1]))).rejects.toThrow();
  });

  it("writeFile accepts absolute in-root and backslash spellings of a user file", async () => {
    await project.writeFile(path.join(tmpDir, "notes", "a.md"), "absolute");
    expect(fs.readFileSync(path.join(tmpDir, "notes/a.md"), "utf-8")).toBe("absolute");

    await project.writeFile("notes\\b.md", "backslash");
    expect(fs.readFileSync(path.join(tmpDir, "notes/b.md"), "utf-8")).toBe("backslash");

    await project.writeBinaryFile(path.join(tmpDir, ".spherse", "attachments", "p.png"), Buffer.from([1]));
    expect(fs.existsSync(path.join(tmpDir, ".spherse/attachments/p.png"))).toBe(true);
  });

  it("writeFile denies engine-internal paths given as absolute in-root or backslash spellings", async () => {
    for (const target of [
      path.join(tmpDir, ".spherse/agents/a/profile.md"),
      path.join(tmpDir, ".spherse/project.yaml"),
      ".spherse\\agents\\a\\profile.md",
    ]) {
      await expect(project.writeFile(target, "x")).rejects.toThrow(/not permitted/);
    }
    await expect(project.renamePath(path.join(tmpDir, ".spherse/project.yaml"), "stolen.yaml")).rejects.toThrow(
      /not permitted/,
    );
    await expect(project.createEntry(path.join(tmpDir, ".spherse/agents/ghost"), "mkdir")).rejects.toThrow(
      /not permitted/,
    );
    expect(fs.existsSync(path.join(tmpDir, "stolen.yaml"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, ".spherse/agents/ghost"))).toBe(false);
  });

  it("write facades still reject absolute paths outside the project", async () => {
    await expect(project.writeFile(`${tmpDir}-bak/escape.md`, "x")).rejects.toThrow(/traversal denied/i);
    await expect(project.writeFile("..\\escape.md", "x")).rejects.toThrow(/traversal denied/i);
    await expect(project.writeBinaryFile("/etc/escape.png", Buffer.from([1]))).rejects.toThrow(
      /traversal denied/i,
    );
    await expect(project.deletePath(`${tmpDir}-bak`)).rejects.toThrow(/traversal denied/i);
  });
});

describe("ProjectService updateIndex / appendFile write facade", () => {
  let tmpDir: string;
  let host: AgentHost;
  let project: ProjectService;
  let dispose: () => Promise<void>;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wb-pm-index-"));
    host = await createAgentHost();
    const fixture = await openService(host, tmpDir, "Test");
    project = fixture.project;
    dispose = fixture.dispose;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await dispose();
    await host.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const writeTool = () =>
    createWriteFileTool({
      projectRoot: tmpDir,
      fsPort: project.fsPort,
      policy: serverAccessPolicy(tmpDir),
      mutex: project.fileWriteMutex,
    });

  it("updateIndex waits for the AGENTS.md lock instead of racing its holder", async () => {
    const { gate, release } = createGate();
    const holding = project.fileWriteMutex.run("AGENTS.md", () => gate);
    let done = false;
    const updating = project.updateIndex("# From UI").then(() => {
      done = true;
    });
    await wait(20);
    expect(done).toBe(false);

    release();
    await holding;
    await updating;
    expect(await project.readIndex()).toBe("# From UI");
  });

  it("updateIndex shares the lock with an in-flight write_file of AGENTS.md and does not lose the host save", async () => {
    const originalWrite = project.fsPort.writeFile.bind(project.fsPort);
    const { gate, release } = createGate();
    let toolHoldsLock = false;
    vi.spyOn(project.fsPort, "writeFile").mockImplementation(async (relPath: string, content: string) => {
      if (relPath === "AGENTS.md") {
        toolHoldsLock = true;
        await gate;
      }
      await originalWrite(relPath, content);
    });

    const toolWrite = writeTool().execute("tc-tool", { path: "AGENTS.md", content: "# From tool" }, undefined);
    let saved = false;
    const saving = project.updateIndex("# From UI").then(() => {
      saved = true;
    });
    await vi.waitFor(() => expect(toolHoldsLock).toBe(true));
    await wait(20);
    expect(saved).toBe(false);

    release();
    await toolWrite;
    await saving;
    expect(await project.readIndex()).toBe("# From UI");
  });

  it("appendFile serializes concurrent read-modify-write appends without losing lines", async () => {
    const fsPort = project.fsPort;
    vi.spyOn(fsPort, "appendFile").mockImplementation(async (relPath: string, content: string) => {
      const current = await fsPort.readFile(relPath).catch(() => "");
      await wait(5);
      await fsPort.writeFile(relPath, `${current}${content}`);
    });

    const total = 8;
    const order: number[] = [];
    await Promise.all(
      Array.from({ length: total }, (_, i) =>
        project.appendFile("notes.log", `entry-${i}\n`).then(() => {
          order.push(i);
        }),
      ),
    );

    const lines = (await readFile(tmpDir, "notes.log")).split("\n").filter(Boolean);
    expect(lines).toHaveLength(total);
    expect(lines).toEqual(Array.from({ length: total }, (_, i) => `entry-${i}`));
    expect(order).toEqual(Array.from({ length: total }, (_, i) => i));
  });

  it("appendFile waits for a write_file on the same path that holds the lock", async () => {
    const originalWrite = project.fsPort.writeFile.bind(project.fsPort);
    const { gate, release } = createGate();
    let toolHoldsLock = false;
    vi.spyOn(project.fsPort, "writeFile").mockImplementation(async (relPath: string, content: string) => {
      if (relPath === "notes.log") {
        toolHoldsLock = true;
        await gate;
      }
      await originalWrite(relPath, content);
    });

    const toolWrite = writeTool().execute("tc-tool", { path: "notes.log", content: "base\n" }, undefined);
    let appended = false;
    const appending = project.appendFile("notes.log", "appended\n").then(() => {
      appended = true;
    });
    await vi.waitFor(() => expect(toolHoldsLock).toBe(true));
    await wait(20);
    expect(appended).toBe(false);

    release();
    await toolWrite;
    await appending;
    expect(await readFile(tmpDir, "notes.log")).toBe("base\nappended\n");
  });

  it("write_file waits for an appendFile that holds the lock on the canonical path", async () => {
    const { gate, release } = createGate();
    vi.spyOn(project.fsPort, "appendFile").mockImplementation(async () => {
      await gate;
    });

    const appending = project.appendFile("notes.log", "line\n");
    await vi.waitFor(() => expect(project.fsPort.appendFile).toHaveBeenCalled());
    let wrote = false;
    const toolWrite = writeTool()
      .execute("tc-tool", { path: "./notes.log", content: "overwritten\n" }, undefined)
      .then(() => {
        wrote = true;
      });
    await wait(20);
    expect(wrote).toBe(false);

    release();
    await appending;
    await toolWrite;
    expect(await readFile(tmpDir, "notes.log")).toBe("overwritten\n");
  });

  it("updateIndex and appendFile are host-initiated writes judged by the server policy", async () => {
    expect(llmAccessPolicy(tmpDir, []).canWrite(".spherse/attachments/host.txt")).toBe(false);

    await project.appendFile(".spherse/attachments/host.txt", "host-line\n");
    expect(await readFile(tmpDir, ".spherse/attachments/host.txt")).toBe("host-line\n");

    await project.updateIndex("# Host");
    expect(await project.readIndex()).toBe("# Host");
  });

  it("appendFile is a facade write: canonical key, parents created, engine-internal and escaping paths denied", async () => {
    const { gate, release } = createGate();
    const holding = project.fileWriteMutex.run("logs/run.log", () => gate);
    let done = false;
    const appending = project.appendFile(path.join(tmpDir, "logs", "run.log"), "a\n").then(() => {
      done = true;
    });
    await wait(20);
    expect(done).toBe(false);
    release();
    await holding;
    await appending;

    await project.appendFile("logs\\run.log", "b\n");
    expect(await readFile(tmpDir, "logs/run.log")).toBe("a\nb\n");

    await expect(project.appendFile(".spherse/project.yaml", "x")).rejects.toThrow(/not permitted/);
    await expect(project.appendFile(path.join(tmpDir, ".spherse/agents/a/profile.md"), "x")).rejects.toThrow(
      /not permitted/,
    );
    await expect(project.appendFile("..\\escape.log", "x")).rejects.toThrow(/traversal denied/i);
  });
});

describe("ProjectService extended write facades (M9)", () => {
  let tmpDir: string;
  let host: AgentHost;
  let project: ProjectService;
  let dispose: () => Promise<void>;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wb-pm-ext-"));
    host = await createAgentHost();
    const fixture = await openService(host, tmpDir, "Test");
    project = fixture.project;
    dispose = fixture.dispose;
  });

  afterEach(async () => {
    await dispose();
    await host.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("createEntry mkdir creates directories recursively", async () => {
    await project.createEntry("a/b/c", "mkdir");
    expect(fs.statSync(path.join(tmpDir, "a/b/c")).isDirectory()).toBe(true);
  });

  it("createEntry touch creates an empty file", async () => {
    await project.createEntry("notes.md", "touch");
    expect(fs.readFileSync(path.join(tmpDir, "notes.md"), "utf-8")).toBe("");
  });

  it("createEntry rejects existing entries with ConflictError", async () => {
    await project.createEntry("x.md", "touch");
    await expect(project.createEntry("x.md", "touch")).rejects.toThrow(/already exists/i);
  });

  it("createEntry denies engine-internal paths", async () => {
    await expect(project.createEntry(".spherse/project.yaml", "touch")).rejects.toThrow(
      /not permitted/,
    );
  });

  it("deletePath removes files and directories; missing paths are a no-op", async () => {
    await project.createEntry("dir/nested.txt", "touch");
    await project.deletePath("dir");
    expect(fs.existsSync(path.join(tmpDir, "dir"))).toBe(false);
    await expect(project.deletePath("never-existed")).resolves.toBeUndefined();
  });

  it("copyFileWithin copies under the mutex with policy checks", async () => {
    await project.writeFile("src.md", "content");
    await project.copyFileWithin("src.md", "export/copy.md");
    expect(fs.readFileSync(path.join(tmpDir, "export/copy.md"), "utf-8")).toBe("content");
  });

  it("copyFileWithin denies writing into engine-internal paths", async () => {
    await project.writeFile("src.md", "content");
    await expect(project.copyFileWithin("src.md", ".spherse/project.yaml")).rejects.toThrow(
      /not permitted/,
    );
  });
});

describe("ProjectService renamePath", () => {
  let tmpDir: string;
  let host: AgentHost;
  let project: ProjectService;
  let dispose: () => Promise<void>;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wb-pm-rename-"));
    host = await createAgentHost();
    const fixture = await openService(host, tmpDir, "Test");
    project = fixture.project;
    dispose = fixture.dispose;
  });

  afterEach(async () => {
    await dispose();
    await host.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("renames files and directories within the same parent", async () => {
    await project.createEntry("dir/old.txt", "touch");
    await project.renamePath("dir/old.txt", "dir/new.txt");
    expect(fs.existsSync(path.join(tmpDir, "dir/new.txt"))).toBe(true);

    await project.renamePath("dir", "folder");
    expect(fs.existsSync(path.join(tmpDir, "folder/new.txt"))).toBe(true);
    expect(fs.readFileSync(path.join(tmpDir, "folder/new.txt"), "utf-8")).toBe("");
  });

  it("allows case-only renames on case-insensitive filesystems (same entity)", async () => {
    await project.writeFile("note.md", "content");
    await project.renamePath("note.md", "NOTE.md");
    const exists =
      fs.existsSync(path.join(tmpDir, "note.md")) || fs.existsSync(path.join(tmpDir, "NOTE.md"));
    expect(exists).toBe(true);
  });

  it("rejects an existing destination with ConflictError", async () => {
    await project.createEntry("a.md", "touch");
    await project.createEntry("b.md", "touch");
    await expect(project.renamePath("a.md", "b.md")).rejects.toThrow(/already exists/i);
  });

  it("throws NotFoundError for a missing source", async () => {
    await expect(project.renamePath("missing.md", "renamed.md")).rejects.toThrow(/not found/i);
  });

  it("denies engine-internal sources and destinations", async () => {
    await project.writeFile("src.md", "content");
    await expect(project.renamePath(".spherse/project.yaml", "stolen.yaml")).rejects.toThrow(
      /not permitted/,
    );
    await expect(project.renamePath("src.md", ".spherse/project.yaml")).rejects.toThrow(
      /not permitted/,
    );
  });

  it("rejects renaming into a different directory (move semantics belong to move_file)", async () => {
    await project.createEntry("a/old.md", "touch");
    await expect(project.renamePath("a/old.md", "b/new.md")).rejects.toThrow(/same directory/i);
  });

  it("denies paths escaping the project root", async () => {
    await project.writeFile("src.md", "content");
    await expect(project.renamePath("../escape.md", "src2.md")).rejects.toThrow(/traversal denied/i);
    await expect(project.renamePath("src.md", "../escape.md")).rejects.toThrow(/traversal denied/i);
  });
});

describe("ProjectService mutex keys", () => {
  let opened: Awaited<ReturnType<typeof openTempProject>>;

  beforeEach(async () => {
    opened = await openTempProject({ projectName: "Mutex" });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await closeProject(opened);
  });

  it("keys facade writes by the normalized project-relative POSIX path", async () => {
    const { project } = opened.handle;
    const { gate, release } = createGate();
    const holding = project.fileWriteMutex.run("notes/a.md", () => gate);
    const calls: string[] = [];
    const sameFile = project.writeFile("./notes/../notes/a.md", "same").then(() => calls.push("same written"));
    const otherFile = project.writeFile("notes/b.md", "other").then(() => calls.push("other written"));

    await vi.waitFor(() => expect(calls).toEqual(["other written"]));
    expect(pathExists(opened.root, "notes/a.md")).toBe(false);

    release();
    await holding;
    await sameFile;
    await otherFile;
    expect(await readFile(opened.root, "notes/a.md")).toBe("same");
  });

  it("shares one FileWriteMutex across the facade, the SkillStore and every agent store", async () => {
    const { project, agents } = opened.handle;
    const agent = await agents.create("mutex-probe", VALID_PROFILE);

    expect(project.fileWriteMutex).toBeInstanceOf(FileWriteMutex);
    expect((project.config as unknown as { fileWriteMutex: FileWriteMutex }).fileWriteMutex).toBe(project.fileWriteMutex);
    expect((project.skill as unknown as { fileWriteMutex: FileWriteMutex }).fileWriteMutex).toBe(project.fileWriteMutex);
    expect(
      (agents.get(agent.id)!.skills as unknown as { fileWriteMutex: FileWriteMutex }).fileWriteMutex,
    ).toBe(project.fileWriteMutex);
  });

  it("SkillStore createSkill takes the project-relative skill dir as its mutex key", async () => {
    const { project } = opened.handle;
    const { gate, release } = createGate();
    const holding = project.fileWriteMutex.run(".spherse/skills/my-skill", () => gate);
    let created = false;
    const creating = project.skill.createSkill("my-skill", "A test skill", "Do the thing.").then((skill) => {
      created = true;
      return skill;
    });

    await wait(20);
    expect(created).toBe(false);
    expect(pathExists(opened.root, ".spherse/skills/my-skill")).toBe(false);

    release();
    await holding;
    await creating;
    expect(pathExists(opened.root, ".spherse/skills/my-skill/SKILL.md")).toBe(true);
  });

  it("installSkillZip takes the same project-relative skill dir as its mutex key", async () => {
    const { project } = opened.handle;
    const { gate, release } = createGate();
    const holding = project.fileWriteMutex.run(".spherse/skills/zipped", () => gate);
    const { strToU8, zipSync } = await import("fflate");
    const zipPath = path.join(opened.root, "zipped.zip");
    fs.writeFileSync(
      zipPath,
      zipSync({
        "zipped/": new Uint8Array(0),
        "zipped/SKILL.md": strToU8("---\nname: zipped\ndescription: A zipped skill\n---\n\nDo the thing.\n"),
      }),
    );
    const installing = project.skill.installSkill(zipPath);

    await wait(40);
    expect(pathExists(opened.root, ".spherse/skills/zipped")).toBe(false);

    release();
    await holding;
    await installing;
    expect(pathExists(opened.root, ".spherse/skills/zipped/SKILL.md")).toBe(true);
  });

  it("serializes a facade deletePath against a SkillStore createSkill on the same skill dir", async () => {
    const { project } = opened.handle;
    const calls: string[] = [];
    const { gate, release } = createGate();
    const fsPort = project.fsPort;
    const originalWrite = fsPort.writeFile.bind(fsPort);
    vi.spyOn(fsPort, "writeFile").mockImplementation(async (relPath: string, content: string) => {
      calls.push(`write:${relPath}`);
      if (relPath.endsWith("SKILL.md")) await gate;
      await originalWrite(relPath, content);
      calls.push(`written:${relPath}`);
    });
    const originalStat = fsPort.stat.bind(fsPort);
    vi.spyOn(fsPort, "stat").mockImplementation(async (relPath: string) => {
      calls.push(`stat:${relPath}`);
      return originalStat(relPath);
    });
    const originalRm = fsPort.rm.bind(fsPort);
    vi.spyOn(fsPort, "rm").mockImplementation(async (relPath: string, options: { recursive: boolean }) => {
      calls.push(`rm:${relPath}`);
      await originalRm(relPath, options);
    });

    const creating = project.skill.createSkill("shared", "A test skill", "Do the thing.");
    await vi.waitFor(() => expect(calls).toContain("write:.spherse/skills/shared/SKILL.md"));

    const removing = project.deletePath(".spherse/skills/shared");
    await wait(20);
    expect(calls.filter((call) => call === "stat:.spherse/skills/shared")).toHaveLength(1);
    expect(calls).not.toContain("rm:.spherse/skills/shared");

    release();
    await creating;
    await removing;
    expect(calls.indexOf("rm:.spherse/skills/shared")).toBeGreaterThan(
      calls.indexOf("written:.spherse/skills/shared/SKILL.md"),
    );
  });
});

describe("ProjectService — fs/changed cordis event", () => {
  let host: AgentHost;
  let rootA: string;
  let rootB: string;
  const disposers: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    host = await createAgentHost();
    rootA = await createTempProject();
    rootB = await createTempProject();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const dispose of disposers.reverse()) await dispose();
    disposers.length = 0;
    await host.dispose();
    await cleanupDir(rootA);
    await cleanupDir(rootB);
  });

  async function openWithSpy(root: string) {
    const opened = await useProjectService(host, { projectRoot: root, storage: makeStorage(root) });
    disposers.push(() => opened.fiber.dispose());
    const handlers: Array<(event: FsWatchEvent) => void> = [];
    const closers: Array<ReturnType<typeof vi.fn>> = [];
    const watchSpy = vi.spyOn(opened.project.fsPort, "watch").mockImplementation((_rel, onChange) => {
      handlers.push(onChange);
      const closer = vi.fn();
      closers.push(closer);
      return closer;
    });
    return { opened, handlers, closers, watchSpy };
  }

  it("lazily starts one shared fsPort.watch on first subscriber and stops when count drops to zero", async () => {
    const { opened, handlers, closers, watchSpy } = await openWithSpy(rootA);
    expect(watchSpy).not.toHaveBeenCalled();

    const seen1: FsWatchEvent[] = [];
    const seen2: FsWatchEvent[] = [];
    const off1 = opened.fiber.ctx.on("fs/changed", (e) => seen1.push(e));
    const off2 = opened.fiber.ctx.on("fs/changed", (e) => seen2.push(e));
    expect(watchSpy).toHaveBeenCalledTimes(1);
    expect(watchSpy).toHaveBeenCalledWith("", expect.any(Function));

    handlers[0]({ relPath: "AGENTS.md", kind: "change" });
    expect(seen1).toEqual([{ relPath: "AGENTS.md", kind: "change" }]);
    expect(seen2).toEqual([{ relPath: "AGENTS.md", kind: "change" }]);

    off1();
    off1();
    expect(closers[0]).not.toHaveBeenCalled();

    handlers[0]({ relPath: "notes.md", kind: "add" });
    expect(seen1).toHaveLength(1);
    expect(seen2).toHaveLength(2);

    off2();
    expect(closers[0]).toHaveBeenCalledTimes(1);

    const off3 = opened.fiber.ctx.on("fs/changed", () => {});
    expect(watchSpy).toHaveBeenCalledTimes(2);
    off3();
    expect(closers[1]).toHaveBeenCalledTimes(1);
  });

  it("isolates fs/changed events across projects on the same host and supports ctx.once", async () => {
    const a = await openWithSpy(rootA);
    const b = await openWithSpy(rootB);
    const seenA: FsWatchEvent[] = [];
    const seenB: FsWatchEvent[] = [];

    const offA = a.opened.fiber.ctx.on("fs/changed", (e) => seenA.push(e));
    b.opened.fiber.ctx.once("fs/changed", (e) => seenB.push(e));

    expect(a.watchSpy).toHaveBeenCalledTimes(1);
    expect(b.watchSpy).toHaveBeenCalledTimes(1);

    a.handlers[0]({ relPath: "a.md", kind: "add" });
    b.handlers[0]({ relPath: "b.md", kind: "change" });

    expect(seenA).toEqual([{ relPath: "a.md", kind: "add" }]);
    expect(seenB).toEqual([{ relPath: "b.md", kind: "change" }]);
    expect(b.closers[0]).toHaveBeenCalledTimes(1);
    expect(a.closers[0]).not.toHaveBeenCalled();

    offA();
    expect(a.closers[0]).toHaveBeenCalledTimes(1);
  });

  it("closes watcher when child component or project fiber disposes and keeps stale disposer harmless", async () => {
    const { opened, closers } = await openWithSpy(rootA);
    const child = opened.fiber.ctx.use({
      name: "fs-consumer",
      inject: ["project"],
      apply(ctx: Context) {
        ctx.on("fs/changed", () => {});
      },
    });
    await child;
    expect(closers).toHaveLength(1);
    expect(closers[0]).not.toHaveBeenCalled();

    await child.dispose();
    expect(closers[0]).toHaveBeenCalledTimes(1);

    const off = opened.fiber.ctx.on("fs/changed", () => {});
    expect(closers).toHaveLength(2);
    await opened.fiber.dispose();
    expect(closers[1]).toHaveBeenCalledTimes(1);
    expect(() => off()).not.toThrow();
  });

  it("throws synchronously when watch is unsupported or fails without leaving dirty state", async () => {
    const storage = makeStorage(rootA);
    storage.fsPort.capabilities = { atomicRename: true, watch: false };
    const unsupported = await useProjectService(host, { projectRoot: rootA, storage });
    disposers.push(() => unsupported.fiber.dispose());
    expect(() => unsupported.fiber.ctx.on("fs/changed", () => {})).toThrow(/not supported/);

    const { opened, handlers, watchSpy } = await openWithSpy(rootB);
    watchSpy.mockImplementationOnce(() => {
      throw new Error("watch boom");
    });
    expect(() => opened.fiber.ctx.on("fs/changed", () => {})).toThrow("watch boom");

    const seen: FsWatchEvent[] = [];
    const off = opened.fiber.ctx.on("fs/changed", (e) => seen.push(e));
    expect(handlers).toHaveLength(1);
    handlers[0]({ relPath: "ok.md", kind: "add" });
    expect(seen).toEqual([{ relPath: "ok.md", kind: "add" }]);
    off();
  });

  it("isolates sync errors, PromiseLike rejections and closer failures", async () => {
    const { opened, handlers, closers } = await openWithSpy(rootA);
    const rejections: unknown[] = [];
    const onUnhandled = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const seen: FsWatchEvent[] = [];
      const offSync = opened.fiber.ctx.on("fs/changed", () => {
        throw new Error("sync boom");
      });
      const offThenable = opened.fiber.ctx.on("fs/changed", () => {
        const thenable = {
          then(_onFulfilled: unknown, onRejected?: (err: Error) => void) {
            onRejected?.(new Error("thenable boom"));
            return Promise.resolve();
          },
        };
        return thenable as unknown as void;
      });
      const offOk = opened.fiber.ctx.on("fs/changed", (e) => seen.push(e));

      handlers[0]({ relPath: "safe.md", kind: "change" });
      await wait(20);
      expect(seen).toEqual([{ relPath: "safe.md", kind: "change" }]);
      expect(rejections).toHaveLength(0);

      closers[0].mockImplementationOnce(() => {
        throw new Error("close boom");
      });
      offSync();
      offThenable();
      expect(() => offOk()).not.toThrow();
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("ProjectService basic info and Windows path fallback", () => {
  it("extracts folder name from Windows backslash paths when creating skeleton or falling back from blank name", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-win-name-"));
    const host = await createAgentHost();
    let dispose: (() => Promise<void>) | undefined;
    try {
      const storage = makeStorage(tmpDir);
      const handle = await openProject(host.ctx, {
        projectRoot: "C:\\Users\\Alice\\MyWinSpace\\",
        storage,
        plugins: [],
      });
      dispose = () => handle.fiber.dispose();

      expect(handle.project.getName()).toBe("MyWinSpace");
      expect(handle.project.getBasicInfo()).toEqual({ name: "MyWinSpace" });

      const events: Array<{ projectId: string; name: string }> = [];
      handle.ctx.on("project/updated", (payload) => {
        events.push(payload);
      });

      const updated = await handle.project.updateName("  Updated Space  ");
      expect(updated).toEqual({ name: "Updated Space" });
      expect(handle.project.getName()).toBe("Updated Space");
      expect(events).toEqual([{ projectId: handle.project.projectId, name: "Updated Space" }]);
    } finally {
      await dispose?.();
      await host.dispose();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
