import { nanoid } from "nanoid";
import { AGENTS_INDEX_TEMPLATE, PRESET_SKILL_SOURCES } from "@spherse/presets";
import { Service, type Context } from "../../cordis.js";
import { PROJECT_META_DIR, type ChangelogEntry } from "../../types.js";
import { loggerOf, type Logger } from "../../logger.js";
import { basename, dirname, join, relative } from "../../utils/paths.js";
import { FileWriteMutex } from "../../utils/file-write-mutex.js";
import { resolveProjectPath } from "../../utils/path-safety.js";
import { serverAccessPolicy, type AccessPolicy } from "../access/access-policy.js";
import { ProjectConfigStore } from "../../store/project-config.js";
import { SkillStore } from "../../store/skill.js";
import { isMissingFileError, type FsPort } from "../../store/fs-port.js";
import type { ProjectStorageOptions } from "../../store/storage-port.js";
import { ConflictError, NotFoundError, ProjectConfigNotFoundError, ValidationError } from "../../errors.js";

export interface ProjectServiceOptions {
  projectRoot: string;
  projectName?: string;
  storage: ProjectStorageOptions;
}

export class ProjectService extends Service {
  static inject = ["fs", "models"];

  private readonly home: Context;
  private readonly logger: Logger;
  private readonly projectName: string | undefined;
  private readonly rootPathResolved: string;
  readonly storage: ProjectStorageOptions;
  readonly rootPath: string;
  readonly fsPort: FsPort;
  readonly fileWriteMutex: FileWriteMutex;
  private configStore: ProjectConfigStore | null = null;
  private skillStore: SkillStore | null = null;
  private cachedServerPolicy: AccessPolicy | undefined;
  isNewProject = false;

  constructor(ctx: Context, options: ProjectServiceOptions) {
    super(ctx, "project");
    this.home = ctx;
    this.logger = loggerOf(ctx);
    this.rootPath = options.projectRoot;
    this.rootPathResolved = resolveProjectPath(options.projectRoot, ".");
    this.projectName = options.projectName;
    this.storage = options.storage;
    this.fsPort = ctx.fs;
    this.fileWriteMutex = new FileWriteMutex();
  }

  async [Service.init](): Promise<void> {
    await this.open();
    this.home.effect(() => () => this.close());
  }

  private async open(): Promise<void> {
    const configStore = new ProjectConfigStore(
      this.fsPort,
      join(PROJECT_META_DIR, "project.yaml"),
      this.logger,
    );
    try {
      await configStore.read();
    } catch (err) {
      if (!(err instanceof ProjectConfigNotFoundError)) throw err;
      this.isNewProject = true;
      await this.createSkeleton(configStore);
    }
    this.configStore = configStore;
    this.skillStore = this.createSkillStore();
  }

  private async createSkeleton(configStore: ProjectConfigStore): Promise<void> {
    await this.fsPort.mkdirp(PROJECT_META_DIR);
    await this.fsPort.mkdirp(join(PROJECT_META_DIR, "agents"));
    const name = this.projectName ?? basename(this.rootPathResolved);
    await configStore.write({ id: nanoid(8), name, created: Date.now() });
    await this.fsPort.writeFileIfMissing("AGENTS.md", AGENTS_INDEX_TEMPLATE);
    await this.fsPort.writeFileIfMissing("CHANGELOG.md", "");
    this.home.logger.info("project created at %s (name: %s)", this.rootPath, name);
  }

  private createSkillStore(): SkillStore {
    return new SkillStore(
      this.fsPort,
      join(PROJECT_META_DIR, "skills"),
      this.fileWriteMutex,
      PRESET_SKILL_SOURCES,
      [join(".agents", "skills")],
      this.storage.installSkillZip,
    );
  }

  private close(): void {
    this.configStore = null;
    this.skillStore = null;
  }

  get config(): ProjectConfigStore {
    if (!this.configStore) throw new Error("Project is not open");
    return this.configStore;
  }

  get skill(): SkillStore {
    if (!this.skillStore) throw new Error("Project is not open");
    return this.skillStore;
  }

  get projectId(): string {
    return this.config.getProjectId();
  }

  private policy(): AccessPolicy {
    this.cachedServerPolicy ??= serverAccessPolicy(this.rootPath);
    return this.cachedServerPolicy;
  }

  private toRelative(resolved: string): string {
    return relative(this.rootPathResolved, resolved);
  }

  async writeFile(relativePath: string, content: string): Promise<void> {
    const resolved = resolveProjectPath(this.rootPath, relativePath);
    this.policy().assertWrite(relativePath);
    const rel = this.toRelative(resolved);
    await this.fileWriteMutex.run(rel, async () => {
      await this.fsPort.mkdirp(dirname(rel));
      await this.fsPort.writeFile(rel, content);
    });
  }

  async createEntry(relativePath: string, action: "mkdir" | "touch"): Promise<void> {
    const resolved = resolveProjectPath(this.rootPath, relativePath);
    this.policy().assertWrite(relativePath);
    const rel = this.toRelative(resolved);
    await this.fileWriteMutex.run(rel, async () => {
      const stat = await this.fsPort.stat(rel);
      if (stat) throw new ConflictError(`Entry already exists: ${relativePath}`);
      if (action === "mkdir") {
        await this.fsPort.mkdirp(rel);
      } else {
        await this.fsPort.mkdirp(dirname(rel));
        await this.fsPort.writeFile(rel, "");
      }
    });
  }

  async deletePath(relativePath: string): Promise<void> {
    const resolved = resolveProjectPath(this.rootPath, relativePath);
    this.policy().assertWrite(relativePath);
    const rel = this.toRelative(resolved);
    await this.fileWriteMutex.run(rel, async () => {
      const stat = await this.fsPort.stat(rel);
      if (!stat) return;
      if (stat.isDirectory) {
        await this.fsPort.rm(rel, { recursive: true });
      } else {
        await this.fsPort.unlink(rel);
      }
    });
  }

  async renamePath(fromRelative: string, toRelative: string): Promise<void> {
    const src = resolveProjectPath(this.rootPath, fromRelative);
    const dest = resolveProjectPath(this.rootPath, toRelative);
    this.policy().assertMoveSource(fromRelative);
    this.policy().assertTransferDest(toRelative);
    if (dirname(dest) !== dirname(src)) {
      throw new ValidationError(`Rename must stay in the same directory: ${fromRelative} → ${toRelative}`);
    }
    const relFrom = this.toRelative(src);
    const relTo = this.toRelative(dest);
    await this.fileWriteMutex.run(relTo, async () => {
      const srcStat = await this.fsPort.stat(relFrom);
      if (!srcStat) throw new NotFoundError(`Entry not found: ${fromRelative}`);
      const destStat = await this.fsPort.stat(relTo);
      const sameEntity =
        destStat !== null &&
        typeof srcStat.id === "string" &&
        srcStat.id === destStat.id &&
        src.toLowerCase() === dest.toLowerCase();
      if (destStat && !sameEntity) {
        throw new ConflictError(`Entry already exists: ${toRelative}`);
      }
      try {
        await this.fsPort.rename(relFrom, relTo);
      } catch (err) {
        if (isMissingFileError(err)) {
          throw new NotFoundError(`Entry not found: ${fromRelative}`);
        }
        throw err;
      }
    });
  }

  async copyFileWithin(fromRelative: string, toRelative: string): Promise<void> {
    const src = resolveProjectPath(this.rootPath, fromRelative);
    const dest = resolveProjectPath(this.rootPath, toRelative);
    this.policy().assertRead(fromRelative);
    this.policy().assertWrite(toRelative);
    const relFrom = this.toRelative(src);
    const relTo = this.toRelative(dest);
    await this.fileWriteMutex.run(relTo, async () => {
      await this.fsPort.mkdirp(dirname(relTo));
      await this.fsPort.copyFile(relFrom, relTo);
    });
  }

  async writeBinaryFile(relativePath: string, data: Uint8Array): Promise<void> {
    const resolved = resolveProjectPath(this.rootPath, relativePath);
    this.policy().assertWrite(relativePath);
    const rel = this.toRelative(resolved);
    await this.fileWriteMutex.run(rel, async () => {
      await this.fsPort.mkdirp(dirname(rel));
      await this.fsPort.writeBinaryFile(rel, data);
    });
  }

  async readIndex(): Promise<string> {
    try {
      return await this.fsPort.readFile("AGENTS.md");
    } catch (err) {
      if (isMissingFileError(err)) return "";
      throw err;
    }
  }

  async updateIndex(content: string): Promise<void> {
    await this.fsPort.writeFile("AGENTS.md", content);
  }

  async appendChangelog(entry: ChangelogEntry): Promise<void> {
    const timestamp = new Date().toISOString();
    const line = `- **[${timestamp}]** ${entry.agent} / ${entry.action} / \`${entry.target}\` — ${entry.description}\n`;
    await this.fsPort.appendFile("CHANGELOG.md", line);
  }

  async regenerateProjectId(newId: string): Promise<void> {
    await this.config.regenerateProjectId(newId);
  }

  getAiAccessSettings(): { deniedPaths: string[] } {
    return this.config.getAiAccessSettings();
  }

  async updateAiAccessSettings(paths: string[]): Promise<{ deniedPaths: string[] }> {
    return this.config.updateAiAccessSettings(paths);
  }

  getWelcomePageSettings(): { path: string | null } {
    return this.config.getWelcomePageSettings();
  }

  async updateWelcomePageSettings(path: string | null): Promise<{ path: string | null }> {
    return this.config.updateWelcomePageSettings(path);
  }

  getSidePanelSettings(): { path: string | null } {
    return this.config.getSidePanelSettings();
  }

  async updateSidePanelSettings(path: string | null): Promise<{ path: string | null }> {
    return this.config.updateSidePanelSettings(path);
  }
}

declare module "cordis" {
  interface Context {
    project: ProjectService;
  }
}
