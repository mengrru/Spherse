import { nanoid } from "nanoid";
import { AGENTS_INDEX_TEMPLATE } from "@spherse/presets";
import { Service, symbols, type Context } from "../../cordis.js";
import "./events.js";
import {
  PROJECT_META_DIR,
  type FloatingPanelConfig,
  type FloatingPanelDefaultPosition,
  type FloatingPanelDefaultSize,
} from "../../types.js";
import { loggerOf, type Logger } from "../../logger.js";
import { dirname, join } from "../../utils/paths.js";
import { FileWriteMutex } from "../../utils/file-write-mutex.js";
import { toProjectRelativePath } from "../../utils/path-safety.js";
import { serverAccessPolicy, type AccessPolicy } from "../access/access-policy.js";
import { ProjectConfigStore, sanitizeStoredProjectName } from "../../store/project-config.js";
import { SkillStore } from "../../store/skill.js";
import { isMissingFileError, type FsPort, type FsWatchEvent } from "../../store/fs-port.js";
import type { ProjectStorageOptions } from "../../store/storage-port.js";
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ProjectConfigNotFoundError,
  ValidationError,
} from "../../errors.js";
import {
  buildAttachmentRelPath,
  buildFileAttachmentRelPath,
  isAttachmentFileRelPath,
  resolveFileAttachmentMime,
  sanitizeFileAttachmentName,
  validateAttachmentBytes,
  validateFileAttachmentBytes,
  type SaveAttachmentOptions,
  type SavedAttachmentResult,
} from "./attachments.js";
import {
  assertUploadTargetPath,
  dedupeFileName,
  sanitizeUploadFilename,
  type UploadFileResult,
} from "./upload.js";
import { pruneStaleToolOutputs } from "../../store/tool-output-store.js";

export interface ProjectServiceOptions {
  projectRoot: string;
  projectName?: string;
  storage: ProjectStorageOptions;
}

interface FsChangeHook {
  readonly callback: (event: FsWatchEvent) => unknown;
  removed: boolean;
}

const DRIVE_ONLY_RE = /^[a-zA-Z]:$/;

function extractFolderName(rawPath: string): string {
  const segments = rawPath
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment.length > 0 && segment !== ".");
  const last = segments[segments.length - 1];
  if (!last || DRIVE_ONLY_RE.test(last)) return "space";
  return sanitizeStoredProjectName(last) ?? "space";
}

export class ProjectService extends Service {
  static inject = ["fs", "models"];

  private readonly home: Context;
  private readonly logger: Logger;
  private readonly projectName: string | undefined;
  private readonly fallbackName: string;
  readonly storage: ProjectStorageOptions;
  readonly rootPath: string;
  readonly fsPort: FsPort;
  readonly fileWriteMutex: FileWriteMutex;
  private configStore: ProjectConfigStore | null = null;
  private skillStore: SkillStore | null = null;
  private cachedServerPolicy: AccessPolicy | undefined;
  private readonly fsChangeHooks: FsChangeHook[] = [];
  private fsWatchCloser: (() => void) | null = null;
  private closed = false;
  isNewProject = false;

  constructor(ctx: Context, options: ProjectServiceOptions) {
    super(ctx, "project");
    this.home = ctx;
    this.logger = loggerOf(ctx);
    this.rootPath = options.projectRoot;
    this.fallbackName = extractFolderName(options.projectRoot);
    this.projectName = options.projectName;
    this.storage = options.storage;
    this.fsPort = ctx.fs;
    this.fileWriteMutex = new FileWriteMutex();
  }

  async [Service.init](): Promise<void> {
    await this.open();
    this.registerFsWatchHook();
    this.home.effect(() => () => this.close());
    void pruneStaleToolOutputs(this.fsPort, this.rootPath, {
      isCancelled: () => this.closed,
      log: this.home.logger,
    });
  }

  private registerFsWatchHook(): void {
    const projectIsolate = this.home[symbols.isolate].project;
    const attach = (
      subscriber: Context,
      listener: (event: FsWatchEvent) => unknown,
      prepend: boolean,
    ) => this.attachFsChangeListener(subscriber, listener, prepend);
    this.home.on("internal/listener", function (this: Context, name, listener, options) {
      if (name !== "fs/changed") return;
      if (this[symbols.isolate].project !== projectIsolate) return;
      return attach(this, listener as (event: FsWatchEvent) => unknown, Boolean(options.prepend));
    });
  }

  private attachFsChangeListener(
    subscriber: Context,
    listener: (event: FsWatchEvent) => unknown,
    prepend: boolean,
  ) {
    return subscriber.effect(() => {
      if (this.closed) {
        throw new Error("Project is not open");
      }
      if (this.fsChangeHooks.length === 0) {
        this.startFsWatch();
      }
      const hook: FsChangeHook = {
        callback: listener,
        removed: false,
      };
      if (prepend) this.fsChangeHooks.unshift(hook);
      else this.fsChangeHooks.push(hook);
      return () => {
        if (hook.removed) return;
        hook.removed = true;
        const idx = this.fsChangeHooks.indexOf(hook);
        if (idx >= 0) this.fsChangeHooks.splice(idx, 1);
        if (this.fsChangeHooks.length === 0) {
          this.stopFsWatch();
        }
      };
    }, 'ctx.on("fs/changed")');
  }

  private startFsWatch(): void {
    if (this.fsWatchCloser) return;
    if (!this.fsPort.capabilities.watch || typeof this.fsPort.watch !== "function") {
      throw new Error("fs watch is not supported by the storage backend");
    }
    this.fsWatchCloser = this.fsPort.watch("", (event) => {
      this.dispatchFsChange(event);
    });
  }

  private stopFsWatch(): void {
    const closer = this.fsWatchCloser;
    this.fsWatchCloser = null;
    if (!closer) return;
    try {
      closer();
    } catch (err) {
      this.home.logger.error(err);
    }
  }

  private dispatchFsChange(event: FsWatchEvent): void {
    if (this.closed) return;
    const hooks = [...this.fsChangeHooks];
    for (const hook of hooks) {
      if (hook.removed) continue;
      try {
        const result = hook.callback.call(this, event);
        if (
          result !== null &&
          (typeof result === "object" || typeof result === "function") &&
          typeof (result as PromiseLike<unknown>).then === "function"
        ) {
          Promise.resolve(result).catch((err: unknown) => {
            this.home.logger.error(err);
          });
        }
      } catch (err) {
        this.home.logger.error(err);
      }
    }
  }

  private async open(): Promise<void> {
    const configStore = new ProjectConfigStore(
      this.fsPort,
      join(PROJECT_META_DIR, "project.yaml"),
      this.fileWriteMutex,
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
    const name = sanitizeStoredProjectName(this.projectName) ?? this.fallbackName;
    await configStore.write({ id: nanoid(8), name, created: Date.now() });
    await this.fsPort.writeFileIfMissing("AGENTS.md", AGENTS_INDEX_TEMPLATE);
    this.home.logger.info("project created at %s (name: %s)", this.rootPath, name);
  }

  private createSkillStore(): SkillStore {
    return new SkillStore(
      this.fsPort,
      join(PROJECT_META_DIR, "skills"),
      this.fileWriteMutex,
      () => import("@spherse/presets/skills").then((m) => m.PRESET_SKILL_SOURCES),
      [join(".agents", "skills")],
      this.storage.installSkillZip,
    );
  }

  private close(): void {
    this.closed = true;
    this.stopFsWatch();
    for (const hook of this.fsChangeHooks) hook.removed = true;
    this.fsChangeHooks.length = 0;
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

  getName(): string {
    return this.config.getProjectName(this.fallbackName);
  }

  getBasicInfo(): { name: string } {
    return { name: this.getName() };
  }

  async updateName(name: string): Promise<{ name: string }> {
    const result = await this.config.updateProjectName(name);
    try {
      await this.home.parallel(this, "project/updated", {
        projectId: this.projectId,
        name: result.name,
      });
    } catch (err) {
      this.home.logger.warn(err);
    }
    return result;
  }

  async reloadConfig(): Promise<void> {
    const prevName = this.getName();
    await this.config.reloadPreservingId(this.projectId);
    const nextName = this.getName();
    if (nextName !== prevName) {
      try {
        await this.home.parallel(this, "project/updated", {
          projectId: this.projectId,
          name: nextName,
        });
      } catch (err) {
        this.home.logger.warn(err);
      }
    }
  }

  async applySyncedConfig(rawYaml: string): Promise<void> {
    const prevName = this.getName();
    await this.config.applySyncedYaml(rawYaml, this.projectId);
    const nextName = this.getName();
    if (nextName !== prevName) {
      try {
        await this.home.parallel(this, "project/updated", {
          projectId: this.projectId,
          name: nextName,
        });
      } catch (err) {
        this.home.logger.warn(err);
      }
    }
  }

  private policy(): AccessPolicy {
    this.cachedServerPolicy ??= serverAccessPolicy(this.rootPath);
    return this.cachedServerPolicy;
  }

  private toRel(relativePath: string): string {
    return toProjectRelativePath(this.rootPath, relativePath);
  }

  async writeFile(relativePath: string, content: string): Promise<void> {
    const rel = this.toRel(relativePath);
    this.policy().assertWrite(rel);
    await this.fileWriteMutex.run(rel, async () => {
      await this.fsPort.mkdirp(dirname(rel));
      await this.fsPort.writeFile(rel, content);
    });
  }

  async createEntry(relativePath: string, action: "mkdir" | "touch"): Promise<void> {
    const rel = this.toRel(relativePath);
    this.policy().assertWrite(rel);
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
    const rel = this.toRel(relativePath);
    this.policy().assertWrite(rel);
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
    const relFrom = this.toRel(fromRelative);
    const relTo = this.toRel(toRelative);
    this.policy().assertMoveSource(relFrom);
    this.policy().assertTransferDest(relTo);
    if (relFrom === "" || relTo === "" || dirname(relFrom) !== dirname(relTo)) {
      throw new ValidationError(`Rename must stay in the same directory: ${fromRelative} → ${toRelative}`);
    }
    await this.fileWriteMutex.run(relTo, async () => {
      const srcStat = await this.fsPort.stat(relFrom);
      if (!srcStat) throw new NotFoundError(`Entry not found: ${fromRelative}`);
      const destStat = await this.fsPort.stat(relTo);
      const sameEntity =
        destStat !== null &&
        typeof srcStat.id === "string" &&
        srcStat.id === destStat.id &&
        relFrom.toLowerCase() === relTo.toLowerCase();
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
    const relFrom = this.toRel(fromRelative);
    const relTo = this.toRel(toRelative);
    this.policy().assertRead(relFrom);
    this.policy().assertWrite(relTo);
    await this.fileWriteMutex.run(relTo, async () => {
      await this.fsPort.mkdirp(dirname(relTo));
      await this.fsPort.copyFile(relFrom, relTo);
    });
  }

  async writeBinaryFile(relativePath: string, data: Uint8Array): Promise<void> {
    const rel = this.toRel(relativePath);
    this.policy().assertWrite(rel);
    await this.fileWriteMutex.run(rel, async () => {
      await this.fsPort.mkdirp(dirname(rel));
      await this.fsPort.writeBinaryFile(rel, data);
    });
  }

  async saveAttachment(
    data: Uint8Array,
    declaredMimeType?: string,
    options?: SaveAttachmentOptions,
  ): Promise<SavedAttachmentResult> {
    const kind = options?.kind ?? "image";
    if (kind === "file") {
      validateFileAttachmentBytes(data);
      const { displayName, ext } = sanitizeFileAttachmentName(options?.filename);
      const mimeType = resolveFileAttachmentMime(declaredMimeType, ext);
      const destRel = buildFileAttachmentRelPath(ext);
      const rel = this.toRel(destRel);
      if (!isAttachmentFileRelPath(rel)) {
        throw new AccessDeniedError(`Access denied: invalid attachment path "${destRel}"`);
      }
      await this.writeBinaryFile(rel, data);
      return {
        type: "file",
        path: rel,
        mimeType,
        name: displayName,
        bytes: data.byteLength,
      };
    }

    const mimeType = validateAttachmentBytes(data, declaredMimeType);
    const destRel = buildAttachmentRelPath(mimeType);
    const rel = this.toRel(destRel);
    if (!isAttachmentFileRelPath(rel)) {
      throw new AccessDeniedError(`Access denied: invalid attachment path "${destRel}"`);
    }
    await this.writeBinaryFile(rel, data);
    return {
      type: "image",
      path: rel,
      mimeType,
      bytes: data.byteLength,
    };
  }

  async deleteAttachment(relativePath: string): Promise<void> {
    const rel = this.toRel(relativePath);
    if (!isAttachmentFileRelPath(rel)) {
      throw new AccessDeniedError(`Access denied: attachment path must be a file inside .spherse/attachments/: ${relativePath}`);
    }
    this.policy().assertWrite(rel);
    await this.fileWriteMutex.run(rel, async () => {
      const stat = await this.fsPort.stat(rel);
      if (!stat) return;
      if (stat.isDirectory) {
        throw new AccessDeniedError(`Access denied: cannot delete attachment directory "${relativePath}"`);
      }
      await this.fsPort.unlink(rel);
    });
  }

  async assertUploadDir(dirPath: string, filename?: string): Promise<string> {
    const relDir = this.toRel(dirPath);
    assertUploadTargetPath(relDir);
    this.policy().assertRead(relDir);
    if (filename !== undefined) {
      sanitizeUploadFilename(filename);
    }
    const dirStat = await this.fsPort.stat(relDir);
    if (!dirStat) throw new NotFoundError("Target directory not found");
    if (!dirStat.isDirectory) throw new ValidationError("Target is not a directory");
    return relDir;
  }

  async uploadFile(dirPath: string, filename: string, data: Uint8Array): Promise<UploadFileResult> {
    const relDir = this.toRel(dirPath);
    assertUploadTargetPath(relDir);
    this.policy().assertRead(relDir);
    const safeName = sanitizeUploadFilename(filename);

    return this.fileWriteMutex.run(`\0upload-dir:${relDir}`, async () => {
      const dirStat = await this.fsPort.stat(relDir);
      if (!dirStat) throw new NotFoundError("Target directory not found");
      if (!dirStat.isDirectory) throw new ValidationError("Target is not a directory");

      let entries;
      try {
        entries = await this.fsPort.readdir(relDir);
      } catch (err) {
        if (isMissingFileError(err)) throw new NotFoundError("Target directory not found");
        throw err;
      }

      const finalName = dedupeFileName(
        new Set(entries.map((entry) => entry.name)),
        safeName,
      );
      const relPath = relDir ? `${relDir}/${finalName}` : finalName;
      await this.writeBinaryFile(relPath, data);
      return {
        path: relPath,
        bytes: data.byteLength,
        renamed: finalName !== safeName,
      };
    });
  }

  async appendFile(relativePath: string, content: string): Promise<void> {
    const rel = this.toRel(relativePath);
    this.policy().assertWrite(rel);
    await this.fileWriteMutex.run(rel, async () => {
      await this.fsPort.mkdirp(dirname(rel));
      await this.fsPort.appendFile(rel, content);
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
    await this.writeFile("AGENTS.md", content);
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

  getFloatingPanelSettings(): { panels: FloatingPanelConfig[] } {
    return this.config.getFloatingPanelSettings();
  }

  async addFloatingPanel(input: {
    path: string;
    name?: string;
    hidden?: boolean;
    defaultSize?: FloatingPanelDefaultSize;
    defaultPosition?: FloatingPanelDefaultPosition;
  }): Promise<{
    panel: FloatingPanelConfig;
    panels: FloatingPanelConfig[];
  }> {
    return this.config.addFloatingPanel(input);
  }

  async updateFloatingPanel(
    id: string,
    patch: {
      path?: string;
      name?: string | null;
      hidden?: boolean;
      defaultSize?: FloatingPanelDefaultSize | null;
      defaultPosition?: FloatingPanelDefaultPosition | null;
    },
  ): Promise<{
    panel: FloatingPanelConfig;
    panels: FloatingPanelConfig[];
  }> {
    return this.config.updateFloatingPanel(id, patch);
  }

  async removeFloatingPanel(id: string): Promise<{
    removed: FloatingPanelConfig;
    panels: FloatingPanelConfig[];
  }> {
    return this.config.removeFloatingPanel(id);
  }
}

declare module "cordis" {
  interface Context {
    project: ProjectService;
  }
}
