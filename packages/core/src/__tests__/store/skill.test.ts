import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import { nanoid } from "nanoid";
import { SkillStore } from "../../store/skill.js";
import { NodeFsPort } from "../../node/node-fs-port.js";
import { FileWriteMutex } from "../../utils/file-write-mutex.js";
import { ConflictError, ValidationError } from "../../errors.js";
import { createTempProject, cleanupDir, writeFile, pathExists } from "../helpers.js";

type BuiltinSource = {
  dir: string;
  files: { relativePath: string; content: string }[];
};

function makeSkillStore(
  skillDir: string,
  builtinSources?: readonly BuiltinSource[] | (() => Promise<readonly BuiltinSource[]>),
  additionalSkillDirs: readonly string[] = [],
): SkillStore {
  const projectRoot = path.dirname(skillDir);
  return new SkillStore(
    new NodeFsPort(projectRoot),
    path.basename(skillDir),
    new FileWriteMutex(),
    builtinSources,
    additionalSkillDirs,
    (zipPath, relSkillDir, fileWriteMutex, options) =>
      import("../../node/node-skill-install.js").then((m) => m.installSkillZip(zipPath, projectRoot, relSkillDir, fileWriteMutex, options)),
  );
}

describe("SkillStore (project-only, backward compat)", () => {
  let skillDir: string;
  let store: SkillStore;

  beforeEach(async () => {
    skillDir = await createTempProject();
    store = makeSkillStore(skillDir);
  });

  afterEach(async () => {
    await cleanupDir(skillDir);
  });

  it("lists skills from subdirectories marked as project source", async () => {
    await writeFile(
      skillDir,
      "brainstorming/SKILL.md",
      "---\nname: brainstorming\ndescription: Brainstorm ideas\n---\n\nDo creative work.",
    );
    await writeFile(
      skillDir,
      "debugging/SKILL.md",
      "---\nname: debugging\ndescription: Debug issues\n---\n\nFind bugs.",
    );
    const skills = await store.list();
    expect(skills).toHaveLength(2);
    const names = skills.map((s) => s.name).sort();
    expect(names).toEqual(["brainstorming", "debugging"]);
    for (const s of skills) {
      expect(s.source).toBe("project");
      expect(s.files).toEqual([]);
    }
  });

  it("gets a single skill by name marked as project source", async () => {
    await writeFile(
      skillDir,
      "my-skill/SKILL.md",
      "---\nname: my-skill\ndescription: My skill\n---\n\nInstructions here.",
    );
    const skill = await store.get("my-skill");
    expect(skill).not.toBeNull();
    expect(skill!.name).toBe("my-skill");
    expect(skill!.description).toBe("My skill");
    expect(skill!.instructions).toContain("Instructions here.");
    expect(skill!.source).toBe("project");
    expect(skill!.files).toEqual([]);
  });

  it("returns null for non-existent skill", async () => {
    expect(await store.get("missing")).toBeNull();
  });

  it("enumerates companion files in a skill directory", async () => {
    await writeFile(
      skillDir,
      "companion/SKILL.md",
      "---\nname: companion\ndescription: Has files\n---\n\nBody.",
    );
    await writeFile(skillDir, "companion/references/foo.md", "# foo");
    await writeFile(skillDir, "companion/scripts/helper.js", "export {}");
    await writeFile(skillDir, "companion/.hidden", "secret");
    await writeFile(skillDir, "companion/assets/logo.txt", "logo");
    const skill = await store.get("companion");
    expect(skill).not.toBeNull();
    expect([...skill!.files].sort()).toEqual([
      "assets/logo.txt",
      "references/foo.md",
      "scripts/helper.js",
    ]);
    expect(skill!.files).not.toContain("SKILL.md");
    expect(skill!.files).not.toContain(".hidden");
  });

  it("skips directories without SKILL.md", async () => {
    await writeFile(skillDir, "empty/README.md", "not a skill");
    const skills = await store.list();
    expect(skills).toHaveLength(0);
  });

  it("skips SKILL.md without required fields", async () => {
    await writeFile(skillDir, "bad/SKILL.md", "---\nname: only-name\n---\ncontent");
    const skills = await store.list();
    expect(skills).toHaveLength(0);
  });

  it("returns empty list for non-existent directory", async () => {
    const emptyStore = makeSkillStore(skillDir + "/nope");
    const skills = await emptyStore.list();
    expect(skills).toHaveLength(0);
  });
});

describe("SkillStore with builtin sources", () => {
  let skillDir: string;

  beforeEach(async () => {
    skillDir = await createTempProject();
  });

  afterEach(async () => {
    await cleanupDir(skillDir);
  });

  const builtinFixture = [
    {
      dir: "x",
      files: [
        { relativePath: "SKILL.md", content: "---\nname: x\ndescription: X\n---\nBody." },
      ],
    },
  ] as const;

  it("lists builtin skills from in-memory sources", async () => {
    const store = makeSkillStore(skillDir, builtinFixture);
    const skills = await store.list();
    expect(skills).toHaveLength(1);
    expect(skills[0].name).toBe("x");
    expect(skills[0].source).toBe("builtin");
    expect(skills[0].filePath.startsWith("builtin://")).toBe(true);
    expect(skills[0].files).toEqual([]);
  });

  it("deduplicates concurrent async builtin loader calls and resets cache after rejection", async () => {
    let calls = 0;
    let shouldFail = true;
    const loader = vi.fn(async () => {
      calls += 1;
      if (shouldFail) throw new Error("transient load failure");
      return builtinFixture;
    });
    const store = makeSkillStore(skillDir, loader);

    await expect(store.list()).rejects.toThrow("transient load failure");
    expect(calls).toBe(1);

    shouldFail = false;
    const [a, b] = await Promise.all([store.list(), store.get("x")]);
    expect(a).toHaveLength(1);
    expect(b?.name).toBe("x");
    expect(calls).toBe(2);

    const c = await store.list();
    expect(c).toHaveLength(1);
    expect(calls).toBe(2);
  });

  it("returns empty list when both builtin and project sources are empty", async () => {
    const store = makeSkillStore(skillDir, []);
    const skills = await store.list();
    expect(skills).toHaveLength(0);
  });

  it("merges sources with project overriding builtin of same name", async () => {
    await writeFile(
      skillDir,
      "x/SKILL.md",
      "---\nname: x\ndescription: Project X\n---\nProject body.",
    );
    const store = makeSkillStore(skillDir, builtinFixture);
    const skills = await store.list();
    expect(skills).toHaveLength(1);
    expect(skills[0].name).toBe("x");
    expect(skills[0].source).toBe("project");
    expect(skills[0].description).toBe("Project X");
  });

  it("get returns project-local when both sources have the name", async () => {
    await writeFile(
      skillDir,
      "x/SKILL.md",
      "---\nname: x\ndescription: Project X\n---\nProject body.",
    );
    const store = makeSkillStore(skillDir, builtinFixture);
    const skill = await store.get("x");
    expect(skill).not.toBeNull();
    expect(skill!.source).toBe("project");
  });

  it("get returns builtin when only builtin has the name", async () => {
    const store = makeSkillStore(skillDir, builtinFixture);
    const skill = await store.get("x");
    expect(skill).not.toBeNull();
    expect(skill!.source).toBe("builtin");
    expect(skill!.files).toEqual([]);
  });

  it("skips builtin sources missing required fields", async () => {
    const badFixture = [
      {
        dir: "bad",
        files: [
          { relativePath: "SKILL.md", content: "---\nname: only-name\n---\ncontent" },
        ],
      },
    ] as const;
    const store = makeSkillStore(skillDir, badFixture);
    const skills = await store.list();
    expect(skills).toHaveLength(0);
  });

  it("skips builtin sources whose files have no SKILL.md entry", async () => {
    const noSkillMdFixture = [
      {
        dir: "no-skill-md",
        files: [{ relativePath: "README.md", content: "# readme" }],
      },
    ] as const;
    const store = makeSkillStore(skillDir, noSkillMdFixture);
    const skills = await store.list();
    expect(skills).toHaveLength(0);
    expect(await store.get("no-skill-md")).toBeNull();
  });

  it("get falls back to builtin when project SKILL.md is malformed", async () => {
    await writeFile(
      skillDir,
      "x/SKILL.md",
      "---\nname: x\n---\nbody",
    );
    const store = makeSkillStore(skillDir, [
      {
        dir: "x",
        files: [
          { relativePath: "SKILL.md", content: "---\nname: x\ndescription: Builtin X\n---\nBuiltin body." },
        ],
      },
    ]);
    const skill = await store.get("x");
    expect(skill).not.toBeNull();
    expect(skill!.source).toBe("builtin");
    expect(skill!.description).toBe("Builtin X");
    expect(skill!.files).toEqual([]);
  });
});

describe("SkillStore with additional project sources", () => {
  let projectRoot: string;
  let skillDir: string;
  let agentsSkillDir: string;

  beforeEach(async () => {
    projectRoot = await createTempProject();
    skillDir = path.join(projectRoot, ".spherse", "skills");
    agentsSkillDir = path.join(projectRoot, ".agents", "skills");
  });

  afterEach(async () => {
    await cleanupDir(projectRoot);
  });

  it("loads skills and companion files from an additional project directory", async () => {
    await writeFile(
      agentsSkillDir,
      "external/SKILL.md",
      "---\nname: external\ndescription: External skill\n---\nExternal body.",
    );
    await writeFile(agentsSkillDir, "external/references/guide.md", "Guide");

    const store = new SkillStore(
      new NodeFsPort(projectRoot),
      ".spherse/skills",
      new FileWriteMutex(),
      undefined,
      [".agents/skills"],
    );
    const skill = await store.get("external");

    expect(skill).toMatchObject({
      name: "external",
      source: "project",
      instructions: "External body.",
      files: ["references/guide.md"],
    });
    expect(skill?.filePath).toBe(".agents/skills/external/SKILL.md");
    expect((await store.list()).map((item) => item.name)).toEqual(["external"]);
  });

  it("prefers the primary project directory over additional directories and builtins", async () => {
    await writeFile(
      skillDir,
      "shared/SKILL.md",
      "---\nname: shared\ndescription: Spherse skill\n---\nSpherse body.",
    );
    await writeFile(
      agentsSkillDir,
      "shared/SKILL.md",
      "---\nname: shared\ndescription: Agent skill\n---\nAgent body.",
    );
    const store = new SkillStore(
      new NodeFsPort(projectRoot),
      ".spherse/skills",
      new FileWriteMutex(),
      [{
        dir: "shared",
        files: [{
          relativePath: "SKILL.md",
          content: "---\nname: shared\ndescription: Builtin skill\n---\nBuiltin body.",
        }],
      }],
      [".agents/skills"],
    );

    expect(await store.get("shared")).toMatchObject({
      description: "Spherse skill",
      instructions: "Spherse body.",
    });
    expect(await store.list()).toHaveLength(1);
    expect((await store.list())[0]).toMatchObject({ description: "Spherse skill" });
  });
});

describe("SkillStore.get containment", () => {
  let projectRoot: string;
  let store: SkillStore;

  const skillMd = (name: string): string =>
    `---\nname: ${name}\ndescription: ${name} skill\n---\nBody.`;

  beforeEach(async () => {
    projectRoot = await createTempProject();
    store = new SkillStore(
      new NodeFsPort(projectRoot),
      ".spherse/skills",
      new FileWriteMutex(),
      undefined,
      [".agents/skills"],
    );
  });

  afterEach(async () => {
    await cleanupDir(projectRoot);
  });

  it("returns null (skill not found) for a name that escapes the skills directory", async () => {
    await writeFile(projectRoot, ".spherse/skills/real/SKILL.md", skillMd("real"));
    await writeFile(projectRoot, ".spherse/agents/historian-abc123/SKILL.md", skillMd("historian"));

    expect(await store.get("real")).toMatchObject({ name: "real" });
    expect(await store.get("../agents/historian-abc123")).toBeNull();
    expect(await store.get("real/../../agents/historian-abc123")).toBeNull();
  });

  it("treats backslashes as separators when checking containment", async () => {
    await writeFile(projectRoot, ".spherse/agents/historian-abc123/SKILL.md", skillMd("historian"));

    expect(await store.get("..\\agents\\historian-abc123")).toBeNull();
    expect(await store.get("nested\\..\\..\\agents\\historian-abc123")).toBeNull();
  });

  it("does not throw for names that escape the project root", async () => {
    await expect(store.get("../../outside")).resolves.toBeNull();
    await expect(store.get("..\\..\\outside")).resolves.toBeNull();
    await expect(store.get("/outside")).resolves.toBeNull();
  });

  it("still resolves nested and dot-segment spellings that stay inside the skill directory", async () => {
    await writeFile(projectRoot, ".spherse/skills/nested/deep/SKILL.md", skillMd("deep"));

    expect(await store.get("nested/deep")).toMatchObject({
      name: "deep",
      filePath: ".spherse/skills/nested/deep/SKILL.md",
    });
    expect(await store.get("./nested/deep")).toMatchObject({ name: "deep" });
    expect(await store.get("nested\\deep")).toMatchObject({ name: "deep" });
  });

  it("falls back to additional and builtin sources only by name, never by an escaping path", async () => {
    await writeFile(projectRoot, ".agents/skills/external/SKILL.md", skillMd("external"));
    await writeFile(projectRoot, ".spherse/agents/bx/SKILL.md", skillMd("bx"));
    const withBuiltin = new SkillStore(
      new NodeFsPort(projectRoot),
      ".spherse/skills",
      new FileWriteMutex(),
      [{ dir: "bx", files: [{ relativePath: "SKILL.md", content: skillMd("bx") }] }],
      [".agents/skills"],
    );

    expect(await withBuiltin.get("external")).toMatchObject({ source: "project", filePath: ".agents/skills/external/SKILL.md" });
    expect(await withBuiltin.get("../agents/bx")).toBeNull();
    expect(await withBuiltin.get("bx")).toMatchObject({ source: "builtin" });
  });
});

interface ZipEntrySpec {
  entryName: string;
  rawEntryName?: string;
  content?: string;
}

function buildZip(specs: ZipEntrySpec[]): string {
  const entries: Record<string, Uint8Array> = {};
  for (const spec of specs) {
    const key = spec.rawEntryName ?? spec.entryName;
    entries[key] = key.endsWith("/") ? new Uint8Array(0) : strToU8(spec.content ?? "");
  }
  const zipPath = path.join(os.tmpdir(), `skill-test-${nanoid()}.zip`);
  fs.writeFileSync(zipPath, zipSync(entries));
  return zipPath;
}

function skillMd(name: string, description = "A test skill", body = "Do the thing."): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
}

describe("SkillStore createSkill", () => {
  let skillDir: string;
  let store: SkillStore;

  beforeEach(async () => {
    skillDir = await createTempProject();
    store = makeSkillStore(skillDir);
  });

  afterEach(async () => {
    await cleanupDir(skillDir);
  });

  it("creates a skill directory with valid frontmatter and body", async () => {
    const skill = await store.createSkill("world-builder", "Builds worlds", "You build worlds.");

    expect(skill.name).toBe("world-builder");
    expect(skill.description).toBe("Builds worlds");
    expect(skill.instructions).toBe("You build worlds.");
    expect(skill.source).toBe("project");
    expect(skill.filePath).toBe(path.join(path.basename(skillDir), "world-builder", "SKILL.md"));

    expect(pathExists(skillDir, "world-builder/SKILL.md")).toBe(true);

    const skills = await store.list();
    expect(skills.some((s) => s.name === "world-builder")).toBe(true);
  });

  it("throws ConflictError when the skill already exists", async () => {
    await store.createSkill("dup", "First", "body");
    await expect(store.createSkill("dup", "Second", "body")).rejects.toBeInstanceOf(ConflictError);
  });

  it.each(["a/b", "a\\b", "a:b", ".hidden", "  ", ""])(
    "rejects invalid name %j with ValidationError",
    async (badName) => {
      await expect(store.createSkill(badName, "desc", "body")).rejects.toBeInstanceOf(ValidationError);
    },
  );

  it("rejects an empty description", async () => {
    await expect(store.createSkill("ok", "   ", "body")).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("SkillStore installSkill", () => {
  let skillDir: string;
  let store: SkillStore;

  beforeEach(async () => {
    skillDir = await createTempProject();
    store = makeSkillStore(skillDir);
  });

  afterEach(async () => {
    await cleanupDir(skillDir);
  });

  it("installs a valid skill zip and exposes it via list", async () => {
    const zipPath = buildZip([
      { entryName: "myskill/" },
      { entryName: "myskill/SKILL.md", content: skillMd("myskill") },
    ]);

    const skill = await store.installSkill(zipPath);

    expect(skill.name).toBe("myskill");
    expect(skill.description).toBe("A test skill");
    expect(skill.instructions).toBe("Do the thing.");
    expect(skill.source).toBe("project");
    expect(pathExists(skillDir, "myskill/SKILL.md")).toBe(true);

    const skills = await store.list();
    expect(skills.some((s) => s.name === "myskill")).toBe(true);
  });

  it("throws ConflictError when the skill folder already exists", async () => {
    const zipPath = buildZip([
      { entryName: "myskill/" },
      { entryName: "myskill/SKILL.md", content: skillMd("myskill") },
    ]);
    await store.createSkill("myskill", "Existing", "body");

    await expect(store.installSkill(zipPath)).rejects.toBeInstanceOf(ConflictError);
  });

  it("rejects a zip missing SKILL.md without creating the skill dir", async () => {
    const zipPath = buildZip([
      { entryName: "myskill/" },
      { entryName: "myskill/other.md", content: "nope" },
    ]);

    await expect(store.installSkill(zipPath)).rejects.toBeInstanceOf(ValidationError);
    expect(pathExists(skillDir, "myskill")).toBe(false);
  });

  it("rejects SKILL.md missing the name frontmatter", async () => {
    const zipPath = buildZip([
      { entryName: "myskill/" },
      { entryName: "myskill/SKILL.md", content: "---\ndescription: d\n---\nbody" },
    ]);

    await expect(store.installSkill(zipPath)).rejects.toBeInstanceOf(ValidationError);
  });

  it("rejects SKILL.md missing the description frontmatter", async () => {
    const zipPath = buildZip([
      { entryName: "myskill/" },
      { entryName: "myskill/SKILL.md", content: "---\nname: myskill\n---\nbody" },
    ]);

    await expect(store.installSkill(zipPath)).rejects.toBeInstanceOf(ValidationError);
  });

  it("rejects when frontmatter name does not match the folder name", async () => {
    const zipPath = buildZip([
      { entryName: "myskill/" },
      { entryName: "myskill/SKILL.md", content: skillMd("other-name") },
    ]);

    await expect(store.installSkill(zipPath)).rejects.toBeInstanceOf(ValidationError);
    expect(pathExists(skillDir, "myskill")).toBe(false);
  });

  it("rejects a zip with more than one top-level folder", async () => {
    const zipPath = buildZip([
      { entryName: "a/", content: undefined },
      { entryName: "a/SKILL.md", content: skillMd("a") },
      { entryName: "b/extra.txt", content: "x" },
    ]);

    await expect(store.installSkill(zipPath)).rejects.toBeInstanceOf(ValidationError);
  });

  it("rejects a zip with a loose top-level file", async () => {
    const zipPath = buildZip([{ entryName: "SKILL.md", content: skillMd("x") }]);

    await expect(store.installSkill(zipPath)).rejects.toBeInstanceOf(ValidationError);
  });

  it("rejects a `..` entry name before extracting anything", async () => {
    const zipPath = buildZip([
      { entryName: "myskill/" },
      { entryName: "myskill/SKILL.md", content: skillMd("myskill") },
      { entryName: "myskill/../../../escape.txt", content: "evil" },
    ]);

    await expect(store.installSkill(zipPath)).rejects.toThrow(
      "zip entry escapes extraction directory: myskill/../../../escape.txt",
    );
    expect(pathExists(skillDir, "myskill")).toBe(false);
  });

  it("rejects an entry that escapes the extraction directory before extracting anything", async () => {
    const zipPath = buildZip([
      { entryName: "myskill/" },
      { entryName: "myskill/SKILL.md", content: skillMd("myskill") },
      { entryName: "myskill/notes.txt", content: "evil", rawEntryName: "myskill/../../escape.txt" },
    ]);

    const failure = await store.installSkill(zipPath).then(() => "resolved", (err: unknown) => err);

    expect(failure).toBeInstanceOf(ValidationError);
    expect(failure).toHaveProperty("message", "zip entry escapes extraction directory: myskill/../../escape.txt");
    expect(pathExists(os.tmpdir(), "escape.txt")).toBe(false);
    expect(pathExists(skillDir, "escape.txt")).toBe(false);
    expect(pathExists(skillDir, "myskill")).toBe(false);
  });

  it("does not leave a half-installed skill on validation failure", async () => {
    const zipPath = buildZip([
      { entryName: "myskill/" },
      { entryName: "myskill/SKILL.md", content: "---\ndescription: d\n---\nbody" },
    ]);

    await expect(store.installSkill(zipPath)).rejects.toBeInstanceOf(ValidationError);
    expect(pathExists(skillDir, "myskill")).toBe(false);
  });

  it.each([".hidden", "foo:bar", "foo\\bar"])(
    "rejects install zip with invalid folder name %j without creating the skill dir",
    async (folder) => {
      const zipPath = buildZip([
        { entryName: `${folder}/` },
        { entryName: `${folder}/SKILL.md`, content: skillMd(folder) },
      ]);

      await expect(store.installSkill(zipPath)).rejects.toBeInstanceOf(ValidationError);
      expect(pathExists(skillDir, folder)).toBe(false);
    },
  );

  it("parses version frontmatter when present", async () => {
    await writeFile(
      skillDir,
      "versioned/SKILL.md",
      "---\nname: versioned\ndescription: Versioned\nversion: 1.2.0\n---\nBody.",
    );
    const skill = await store.get("versioned");
    expect(skill).not.toBeNull();
    expect(skill!.version).toBe("1.2.0");
  });

  it("omits version when frontmatter has none or a blank value", async () => {
    await writeFile(
      skillDir,
      "plain/SKILL.md",
      "---\nname: plain\ndescription: Plain\n---\nBody.",
    );
    await writeFile(
      skillDir,
      "blank/SKILL.md",
      "---\nname: blank\ndescription: Blank\nversion: '  '\n---\nBody.",
    );
    expect((await store.get("plain"))!.version).toBeUndefined();
    expect((await store.get("blank"))!.version).toBeUndefined();
  });
});

describe("SkillStore installSkill overwrite", () => {
  let skillDir: string;
  let store: SkillStore;

  beforeEach(async () => {
    skillDir = await createTempProject();
    store = makeSkillStore(skillDir);
  });

  afterEach(async () => {
    await cleanupDir(skillDir);
  });

  it("replaces an existing skill when overwrite is true", async () => {
    await store.createSkill("myskill", "Old", "Old body");
    const zipPath = buildZip([
      { entryName: "myskill/" },
      {
        entryName: "myskill/SKILL.md",
        content: "---\nname: myskill\ndescription: New\nversion: 2.0.0\n---\nNew body.",
      },
    ]);

    const skill = await store.installSkill(zipPath, { overwrite: true });

    expect(skill.description).toBe("New");
    expect(skill.version).toBe("2.0.0");
    const refreshed = await store.get("myskill");
    expect(refreshed!.description).toBe("New");
    expect(refreshed!.instructions).toBe("New body.");
  });

  it("removes stale files from the previous version on overwrite", async () => {
    await writeFile(
      skillDir,
      "myskill/SKILL.md",
      "---\nname: myskill\ndescription: Old\n---\nOld body.",
    );
    await writeFile(skillDir, "myskill/references/old.md", "# old");
    const zipPath = buildZip([
      { entryName: "myskill/" },
      { entryName: "myskill/SKILL.md", content: skillMd("myskill") },
      { entryName: "myskill/references/new.md", content: "# new" },
    ]);

    await store.installSkill(zipPath, { overwrite: true });

    expect(pathExists(skillDir, "myskill/references/new.md")).toBe(true);
    expect(pathExists(skillDir, "myskill/references/old.md")).toBe(false);
    const refreshed = await store.get("myskill");
    expect(refreshed!.files).toEqual(["references/new.md"]);
  });

  it("still throws ConflictError when overwrite is not requested", async () => {
    await store.createSkill("myskill", "Existing", "body");
    const zipPath = buildZip([
      { entryName: "myskill/" },
      { entryName: "myskill/SKILL.md", content: skillMd("myskill") },
    ]);

    await expect(store.installSkill(zipPath)).rejects.toBeInstanceOf(ConflictError);
  });

  it("leaves the existing skill untouched when the replacement zip is invalid", async () => {
    await writeFile(
      skillDir,
      "myskill/SKILL.md",
      "---\nname: myskill\ndescription: Old\n---\nOld body.",
    );
    const zipPath = buildZip([
      { entryName: "myskill/" },
      { entryName: "myskill/SKILL.md", content: "---\ndescription: no name\n---\nbody" },
    ]);

    await expect(store.installSkill(zipPath, { overwrite: true })).rejects.toBeInstanceOf(
      ValidationError,
    );
    const refreshed = await store.get("myskill");
    expect(refreshed!.description).toBe("Old");
    expect(refreshed!.instructions).toBe("Old body.");
  });

  it("treats overwrite of a missing skill as a fresh install", async () => {
    const zipPath = buildZip([
      { entryName: "fresh/" },
      { entryName: "fresh/SKILL.md", content: skillMd("fresh") },
    ]);

    const skill = await store.installSkill(zipPath, { overwrite: true });

    expect(skill.name).toBe("fresh");
    expect(pathExists(skillDir, "fresh/SKILL.md")).toBe(true);
  });
});
