import { parseFrontmatter, stringifyFrontmatter } from "../utils/frontmatter.js";
import type { SkillDefinition } from "../types.js";
import type { FsPort } from "./fs-port.js";
import type { SkillZipInstaller } from "./storage-port.js";
import { shouldSkipDirEntry } from "../utils/fs-walk.js";
import { join } from "../utils/paths.js";
import { isPathInside } from "../utils/path-safety.js";
import type { FileWriteMutex } from "../utils/file-write-mutex.js";
import { ConflictError, ValidationError } from "../errors.js";
import { installSkillZipBytes } from "./skill-zip.js";

type PresetSkillSource = {
  dir: string;
  files: { relativePath: string; content: string }[];
};

export type BuiltinSkillSources =
  | readonly PresetSkillSource[]
  | (() => Promise<readonly PresetSkillSource[]>);

const INVALID_SKILL_NAME_RE = /[/\\:]/;

function parseSkillVersion(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

export class SkillStore {
  private relSkillDir: string;
  private additionalSkillDirs: string[];
  private builtinSources?: BuiltinSkillSources;
  private builtinPromise?: Promise<SkillDefinition[]>;
  private fileWriteMutex: FileWriteMutex;
  private readonly zipInstaller?: SkillZipInstaller;
  private readonly fsPort: FsPort;

  constructor(
    fsPort: FsPort,
    relSkillDir: string,
    fileWriteMutex: FileWriteMutex,
    builtinSources?: BuiltinSkillSources,
    additionalSkillDirs: readonly string[] = [],
    zipInstaller?: SkillZipInstaller,
  ) {
    this.fsPort = fsPort;
    this.relSkillDir = relSkillDir;
    this.zipInstaller = zipInstaller;
    this.additionalSkillDirs = [...additionalSkillDirs];
    this.builtinSources = builtinSources;
    this.fileWriteMutex = fileWriteMutex;
  }

  private loadBuiltinSkills(): Promise<SkillDefinition[]> {
    if (!this.builtinSources) return Promise.resolve([]);
    if (!this.builtinPromise) {
      const source = this.builtinSources;
      const promise = (
        typeof source === "function" ? source() : Promise.resolve(source)
      )
        .then((sources) => this.parseBuiltin(sources))
        .catch((err) => {
          if (this.builtinPromise === promise) this.builtinPromise = undefined;
          throw err;
        });
      this.builtinPromise = promise;
    }
    return this.builtinPromise;
  }

  async list(): Promise<SkillDefinition[]> {
    const byName = new Map<string, SkillDefinition>();

    for (const skill of await this.loadBuiltinSkills()) {
      byName.set(skill.name, skill);
    }

    for (const relDir of this.additionalSkillDirs) {
      const additionalSkills = await this.listProject(relDir);
      for (const skill of additionalSkills) {
        byName.set(skill.name, skill);
      }
    }

    const projectSkills = await this.listProject(this.relSkillDir);
    for (const skill of projectSkills) {
      byName.set(skill.name, skill);
    }

    return Array.from(byName.values());
  }

  async get(name: string): Promise<SkillDefinition | null> {
    const projectSkill = await this.parseSkill(this.relSkillDir, name);
    if (projectSkill) return projectSkill;

    for (const relDir of this.additionalSkillDirs) {
      const additionalSkill = await this.parseSkill(relDir, name);
      if (additionalSkill) return additionalSkill;
    }

    const builtin = (await this.loadBuiltinSkills()).find((s) => s.name === name);
    return builtin ?? null;
  }

  async createSkill(name: string, description: string, instructions: string): Promise<SkillDefinition> {
    this.assertValidSkillName(name);
    const trimmedName = name.trim();
    const trimmedDescription = description.trim();
    if (!trimmedDescription) throw new ValidationError("skill description is required");

    const relSkillDir = join(this.relSkillDir, trimmedName);
    await this.fileWriteMutex.run(relSkillDir, async () => {
      if ((await this.fsPort.stat(relSkillDir).catch(() => null)) !== null) {
        throw new ConflictError(`Skill "${trimmedName}" already exists`);
      }
      await this.fsPort.mkdirp(relSkillDir);
      const content = stringifyFrontmatter(instructions, { name: trimmedName, description: trimmedDescription });
      await this.fsPort.writeFile(join(relSkillDir, "SKILL.md"), content);
    });

    const created = await this.get(trimmedName);
    if (!created) {
      throw new Error(`skill "${trimmedName}" not found after creation`);
    }
    return created;
  }

  async installSkill(zipPath: string, options?: { overwrite?: boolean }): Promise<SkillDefinition> {
    if (!this.zipInstaller) {
      throw new Error("skill zip install is not supported on this host");
    }
    const skillFolder = await this.zipInstaller(zipPath, this.relSkillDir, this.fileWriteMutex, options);

    const installed = await this.get(skillFolder);
    if (!installed) {
      throw new Error(`skill "${skillFolder}" not found after install`);
    }
    return installed;
  }

  async installSkillBytes(zipBytes: Uint8Array, options?: { overwrite?: boolean }): Promise<SkillDefinition> {
    const skillFolder = await installSkillZipBytes(
      zipBytes,
      this.fsPort,
      this.relSkillDir,
      this.fileWriteMutex,
      options,
    );

    const installed = await this.get(skillFolder);
    if (!installed) {
      throw new Error(`skill "${skillFolder}" not found after install`);
    }
    return installed;
  }

  private assertValidSkillName(name: string): void {
    const trimmed = name.trim();
    if (!trimmed) throw new ValidationError("skill name is required");
    if (INVALID_SKILL_NAME_RE.test(trimmed)) {
      throw new ValidationError("skill name must not contain '/', '\\', or ':'");
    }
    if (trimmed.startsWith(".")) {
      throw new ValidationError("skill name must not start with '.'");
    }
  }

  private async listProject(relDir: string): Promise<SkillDefinition[]> {
    try {
      const entries = await this.fsPort.readdir(relDir);
      const dirs = entries.filter((e) => e.isDirectory);
      const skills = await Promise.all(dirs.map((d) => this.parseSkill(relDir, d.name)));
      return skills.filter((s): s is SkillDefinition => s !== null);
    } catch {
      return [];
    }
  }

  private async parseSkill(relDir: string, dirName: string): Promise<SkillDefinition | null> {
    const skillDir = join(relDir, dirName.replace(/\\/g, "/"));
    const skillMdPath = join(skillDir, "SKILL.md");
    if (!isPathInside(relDir, skillDir)) return null;
    try {
      const raw = await this.fsPort.readFile(skillMdPath);
      const { data, content } = parseFrontmatter(raw);

      if (typeof data.name !== "string" || !data.name || typeof data.description !== "string" || !data.description) return null;

      const files = await this.collectSkillFiles(skillDir);
      return {
        name: data.name,
        description: data.description,
        instructions: content.trim(),
        filePath: skillMdPath,
        source: "project",
        files,
        version: parseSkillVersion(data.version),
      };
    } catch {
      return null;
    }
  }

  private async collectSkillFiles(relSkillDir: string): Promise<string[]> {
    const result: string[] = [];
    const walk = async (rel: string) => {
      const entries = await this.fsPort.readdir(rel).catch(() => null);
      if (!entries) return;
      for (const entry of entries) {
        if (shouldSkipDirEntry(entry.name)) continue;
        const relName = rel === relSkillDir ? entry.name : `${rel.slice(relSkillDir.length + 1)}/${entry.name}`;
        if (entry.isDirectory) {
          await walk(join(rel, entry.name));
        } else if (relName !== "SKILL.md") {
          result.push(relName);
        }
      }
    };
    await walk(relSkillDir);
    return result.sort();
  }

  private parseBuiltin(
    sources: readonly PresetSkillSource[] | undefined,
  ): SkillDefinition[] {
    if (!sources) return [];
    const skills: SkillDefinition[] = [];
    for (const source of sources) {
      const skillFile = source.files.find((f) => f.relativePath === "SKILL.md");
      if (!skillFile) continue;
      const { data, content } = parseFrontmatter(skillFile.content);
      if (typeof data.name !== "string" || !data.name || typeof data.description !== "string" || !data.description) continue;
      skills.push({
        name: data.name,
        description: data.description,
        instructions: content.trim(),
        filePath: `builtin://${source.dir}/SKILL.md`,
        source: "builtin",
        files: [],
        version: parseSkillVersion(data.version),
      });
    }
    return skills;
  }
}
