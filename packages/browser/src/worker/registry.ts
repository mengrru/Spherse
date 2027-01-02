import {
  ConflictError,
  createStoragePlugin,
  extractMarketplaceProjectArchive,
  MAX_PROJECT_NAME_LENGTH,
  normalizeProjectName,
  openProject,
  parseLocalProjectZip,
  parseMarketplaceProjectZip,
  type AgentHost,
  type Logger,
  type OpenProjectHandle,
  type SafeZipArchive,
} from "@spherse/core";
import { OpfsFsPort } from "@spherse/storage/opfs";
import { GLOBAL_BUS_PROJECT_ID, PROJECT_ZIP_ERROR_CODES, RpcErrorCode } from "@spherse/contracts";
import { RpcAppError, type RpcLogger, type RpcProjectInfo } from "@spherse/rpc/host";
import type { RunConfigFanout } from "@spherse/rpc/model-settings";
import {
  attachProjectRpc,
  closeProject,
  type AnyRpcChannel,
  type AnyRpcGroup,
  type ProjectChatHub,
  type RpcRegistry,
} from "@spherse/rpc/registry";
import { getWorkerOpfsRootPort, readOpfsJson, storageScope, writeOpfsJson } from "./opfs-json.js";
import { applyQuickStartTemplate } from "./quickstart.js";

export type BrowserProjectTemplate = "empty" | "quickstart";

export interface CreateProjectOptions {
  template?: BrowserProjectTemplate;
  locale?: string;
}

const REGISTRY_FILE = `${storageScope()}spherse-registry.json`;
const MAX_INSTALL_NAME_ATTEMPTS = 100;
const VALID_PROJECT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const BROWSER_IGNORED_PROJECT_ENTRY_RE =
  /^\.spherse\/agents\/[^/]+\/(?:sessions\.db.*|memory\/memory\.db.*)$/i;

export interface RegistryEntry {
  id: string;
  name: string;
  dirName: string;
  createdAt: number;
  lastOpened: string;
}

export interface DeleteProjectResult {
  readonly cleanupDeferred?: boolean;
}

interface RegistryFile {
  projects: RegistryEntry[];
  pendingDeletes?: string[];
}

interface RemovingOperation {
  readonly kind: "remove" | "delete";
  readonly projectId: string;
  readonly done: Promise<void>;
  readonly outcome: Promise<unknown>;
}

export interface ProjectRecord {
  projectId: string;
  entry: RegistryEntry;
  handle: OpenProjectHandle;
  fsPort: OpfsFsPort;
  rpc: RpcRegistry;
}

export interface CloudSpacePreHydrateTarget {
  readonly fsPort: OpfsFsPort;
  readonly dirName: string;
  readonly localProjectId: string;
  readonly displayName: string;
}

export interface BrowserProjectRegistryOptions<Extra extends object = object> {
  chatHub: ProjectChatHub;
  fanout: RunConfigFanout;
  groups: ReadonlyArray<AnyRpcGroup>;
  channels?: ReadonlyArray<AnyRpcChannel>;
  config?: Extra;
  logger?: RpcLogger;
  onProjectOpened?: (record: ProjectRecord) => Promise<void> | void;
  onProjectBeforeDelete?: (dirName: string, projectId: string) => Promise<void> | void;
  onProjectDeleted?: (dirName: string) => Promise<void> | void;
}

function sanitizeName(name: string): string {
  const sanitized = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return sanitized.length > 0 ? sanitized : "project";
}

function normalizeProjectDisplayName(raw: string): string {
  let stripped = "";
  for (const ch of raw.normalize("NFC")) {
    const code = ch.charCodeAt(0);
    stripped += code <= 0x1f || code === 0x7f ? " " : ch;
  }
  const cleaned = stripped.replace(/\s+/g, " ").trim();
  const truncated = Array.from(cleaned).slice(0, MAX_PROJECT_NAME_LENGTH).join("").trim();
  return truncated;
}

function deriveNameFromZipFilename(filename?: string): string {
  if (!filename) return "";
  const base = filename.split(/[/\\]/).pop() ?? "";
  const withoutExt = base.replace(/\.zip$/i, "");
  return normalizeProjectDisplayName(withoutExt);
}

function isValidProjectId(id: unknown): id is string {
  return typeof id === "string" && VALID_PROJECT_ID_RE.test(id) && id !== GLOBAL_BUS_PROJECT_ID;
}

function isValidProjectDirName(dirName: unknown): dirName is string {
  return (
    typeof dirName === "string" &&
    dirName.length > 0 &&
    dirName !== "." &&
    dirName !== ".." &&
    !/[/\\]/.test(dirName)
  );
}

function isQuotaExceededError(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === "QuotaExceededError";
}

async function opfsProjectDirExists(dirName: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) return false;
  const rootPort = await getWorkerOpfsRootPort();
  return (await rootPort.stat(`${storageScope()}projects/${dirName}`)) !== null;
}

export function isBrowserIgnoredProjectEntry(relPath: string): boolean {
  return BROWSER_IGNORED_PROJECT_ENTRY_RE.test(relPath);
}

export class BrowserProjectRegistry<Extra extends object = object> {
  private entries: RegistryEntry[] = [];
  private pendingDeletes = new Set<string>();
  private readonly records = new Map<string, ProjectRecord>();
  private readonly pendingOpens = new Map<string, Promise<ProjectRecord>>();
  private readonly pendingCreates = new Set<Promise<unknown>>();
  private readonly removing = new Map<string, RemovingOperation>();
  private readonly reservedDirs = new Set<string>();
  private readonly reservedNames = new Set<string>();
  private readonly reservedProjectIds = new Set<string>();
  private readonly failedWarmupByDir = new Map<string, string>();
  private persistChain: Promise<void> = Promise.resolve();
  private closing = false;
  private closeAllPromise: Promise<void> | null = null;
  private readonly host: AgentHost;
  private readonly logger: Logger;
  private readonly rpcLogger: RpcLogger | undefined;
  private readonly chatHub: ProjectChatHub;
  private readonly fanout: RunConfigFanout;
  private readonly groups: ReadonlyArray<AnyRpcGroup>;
  private readonly channels: ReadonlyArray<AnyRpcChannel>;
  private readonly config: Extra | undefined;
  private readonly onProjectOpened: ((record: ProjectRecord) => Promise<void> | void) | undefined;
  private readonly onProjectBeforeDelete:
    | ((dirName: string, projectId: string) => Promise<void> | void)
    | undefined;
  private readonly onProjectDeleted: ((dirName: string) => Promise<void> | void) | undefined;

  constructor(logger: Logger, host: AgentHost, options: BrowserProjectRegistryOptions<Extra>) {
    this.logger = logger;
    this.host = host;
    this.chatHub = options.chatHub;
    this.fanout = options.fanout;
    this.groups = options.groups;
    this.channels = options.channels ?? [];
    this.config = options.config;
    this.rpcLogger = options.logger;
    this.onProjectOpened = options.onProjectOpened;
    this.onProjectBeforeDelete = options.onProjectBeforeDelete;
    this.onProjectDeleted = options.onProjectDeleted;
  }

  async load(): Promise<void> {
    const file = await readOpfsJson<RegistryFile>(REGISTRY_FILE, { projects: [] });
    const rawProjects = Array.isArray(file.projects) ? file.projects : [];
    this.entries = rawProjects.filter((entry) => {
      if (isValidProjectDirName(entry?.dirName)) return true;
      this.logger.warn({ entry }, "ignoring registry entry with invalid dirName");
      return false;
    });
    const liveDirs = new Set(this.entries.map((entry) => entry.dirName));
    this.pendingDeletes.clear();
    if (Array.isArray(file.pendingDeletes)) {
      for (const candidate of file.pendingDeletes) {
        if (isValidProjectDirName(candidate) && !liveDirs.has(candidate)) {
          this.pendingDeletes.add(candidate);
        }
      }
    }
    await this.drainPendingDeletes();
    await this.warmup();
  }

  private async destroyProjectDir(
    fsPort: OpfsFsPort | undefined,
    dirName: string,
  ): Promise<void> {
    if (!isValidProjectDirName(dirName)) {
      throw new Error(`Invalid project directory name: ${String(dirName)}`);
    }
    if (this.onProjectDeleted) {
      await Promise.resolve(this.onProjectDeleted(dirName)).catch((err) => {
        this.logger.warn({ err, dirName }, "failed to clean up project sidecar state");
      });
    }
    if (fsPort) {
      await fsPort.destroy();
      return;
    }
    const rootPort = await getWorkerOpfsRootPort();
    await rootPort.rm(`${storageScope()}projects/${dirName}`, { recursive: true });
  }

  private async drainPendingDeletes(): Promise<void> {
    if (this.pendingDeletes.size === 0) return;
    const dirs = [...this.pendingDeletes];
    const cleared: string[] = [];
    for (const dirName of dirs) {
      try {
        await this.destroyProjectDir(undefined, dirName);
        cleared.push(dirName);
      } catch (err) {
        this.logger.warn({ err, dirName }, "failed to clean up pending deleted project directory");
      }
    }
    if (cleared.length === 0) return;
    const clearedSet = new Set(cleared);
    try {
      await this.persistState((currentProjects, currentPending) => {
        const nextPending = currentPending.filter((dir) => !clearedSet.has(dir));
        if (nextPending.length === currentPending.length) return null;
        return { projects: [...currentProjects], pendingDeletes: nextPending };
      });
    } catch (err) {
      this.logger.warn({ err, cleared }, "failed to persist cleared pendingDeletes");
    }
  }

  private async warmup(): Promise<void> {
    for (const entry of [...this.entries]) {
      try {
        await this.ensureOpen(entry);
      } catch (err) {
        if (entry.id) this.failedWarmupByDir.set(entry.dirName, entry.id);
        this.logger.warn({ err, dirName: entry.dirName }, "project warmup failed, skipping runtime");
      }
    }
  }

  private persistState(
    updater: (
      currentProjects: readonly RegistryEntry[],
      currentPendingDeletes: readonly string[],
    ) => { projects: RegistryEntry[]; pendingDeletes: string[] } | null,
  ): Promise<void> {
    const run = this.persistChain.then(async () => {
      const next = updater(this.entries, [...this.pendingDeletes]);
      if (next === null) return;
      const dedupedPending = [...new Set(next.pendingDeletes)];
      const payload: RegistryFile =
        dedupedPending.length > 0
          ? { projects: next.projects, pendingDeletes: dedupedPending }
          : { projects: next.projects };
      await writeOpfsJson(REGISTRY_FILE, payload);
      this.entries = next.projects;
      this.pendingDeletes = new Set(dedupedPending);
    });
    this.persistChain = run.catch(() => {});
    return run;
  }

  private persistUpdate(
    updater: (current: readonly RegistryEntry[]) => RegistryEntry[] | null,
  ): Promise<void> {
    return this.persistState((currentProjects, currentPending) => {
      const nextProjects = updater(currentProjects);
      if (nextProjects === null) return null;
      return { projects: nextProjects, pendingDeletes: [...currentPending] };
    });
  }

  private isDirNameTaken(dirName: string): boolean {
    return (
      this.entries.some((entry) => entry.dirName === dirName) ||
      this.pendingDeletes.has(dirName) ||
      this.reservedDirs.has(dirName) ||
      this.pendingOpens.has(dirName) ||
      this.removing.has(dirName)
    );
  }

  private dirNameFor(name: string): string {
    const base = sanitizeName(name);
    if (!this.isDirNameTaken(base)) return base;
    for (let i = 2; ; i += 1) {
      const candidate = `${base}-${i}`;
      if (!this.isDirNameTaken(candidate)) return candidate;
    }
  }

  private reserveDisplayName(baseName: string): string {
    const chars = Array.from(baseName);
    for (let i = 1; i <= MAX_INSTALL_NAME_ATTEMPTS; i += 1) {
      const suffix = i === 1 ? "" : `-${i}`;
      const maxBaseLen = Math.max(1, MAX_PROJECT_NAME_LENGTH - suffix.length);
      const prefix = chars.slice(0, maxBaseLen).join("").trim() || "space";
      const candidate = `${prefix}${suffix}`;
      if (
        this.entries.some((entry) => {
          const liveName = this.records.get(entry.id)?.handle.project.getName() ?? entry.name;
          return liveName === candidate;
        }) ||
        this.reservedNames.has(candidate)
      ) {
        continue;
      }
      this.reservedNames.add(candidate);
      return candidate;
    }
    throw new ConflictError(`unable to find a free target name for "${baseName}"`);
  }

  private async reserveFreeDirName(baseName: string): Promise<string> {
    const baseDir = sanitizeName(baseName);
    for (let i = 1; i <= MAX_INSTALL_NAME_ATTEMPTS; i += 1) {
      const candidateDir = i === 1 ? baseDir : `${baseDir}-${i}`;
      if (this.isDirNameTaken(candidateDir)) {
        continue;
      }
      if (await opfsProjectDirExists(candidateDir)) {
        continue;
      }
      if (this.isDirNameTaken(candidateDir)) {
        continue;
      }
      this.reservedDirs.add(candidateDir);
      return candidateDir;
    }
    throw new ConflictError(`unable to find a free target directory for "${baseName}"`);
  }

  private async reserveInstallTarget(
    displayBaseName: string,
    dirBaseName = displayBaseName,
  ): Promise<{ displayName: string; dirName: string }> {
    const displayName = this.reserveDisplayName(displayBaseName);
    try {
      const dirName = await this.reserveFreeDirName(dirBaseName);
      return { displayName, dirName };
    } catch (err) {
      this.reservedNames.delete(displayName);
      throw err;
    }
  }

  async create(name: string, options?: CreateProjectOptions): Promise<string> {
    const trimmed = normalizeProjectName(name);
    if (options?.template === "quickstart") {
      return this.createQuickStart(trimmed, options.locale);
    }
    for (;;) {
      const existingByName = this.entries.find((entry) => {
        const liveName = this.records.get(entry.id)?.handle.project.getName() ?? entry.name;
        return liveName === trimmed;
      });
      if (!existingByName) break;
      const inFlightRemoval = this.removing.get(existingByName.dirName);
      if (inFlightRemoval) {
        await inFlightRemoval.done;
        continue;
      }
      const record = await this.ensureOpen(existingByName);
      return record.projectId;
    }
    const dirName = this.dirNameFor(trimmed);
    this.reservedDirs.add(dirName);
    this.reservedNames.add(trimmed);
    try {
      const entry: RegistryEntry = {
        id: "",
        name: trimmed,
        dirName,
        createdAt: Date.now(),
        lastOpened: new Date().toISOString(),
      };
      const record = await this.ensureOpen(entry);
      await this.persistUpdate((current) => [...current, record.entry]);
      return record.projectId;
    } finally {
      this.reservedDirs.delete(dirName);
      this.reservedNames.delete(trimmed);
    }
  }

  private async createQuickStart(baseName: string, locale?: string): Promise<string> {
    if (this.closing) {
      throw new Error("Browser project registry is closing");
    }
    const task = (async () => {
      const { displayName, dirName } = await this.reserveInstallTarget(baseName, "quick-start");
      const storeKeyPrefix = `${storageScope()}projects/${dirName}`;
      let fsPort: OpfsFsPort | undefined;
      let record: ProjectRecord | undefined;
      let releaseReservedProjectId: (() => void) | undefined;
      try {
        fsPort = await OpfsFsPort.open(storeKeyPrefix);
        const entry: RegistryEntry = {
          id: "",
          name: displayName,
          dirName,
          createdAt: Date.now(),
          lastOpened: new Date().toISOString(),
        };
        const opened = await this.doOpen(entry, { fsPort, deferPublish: true });
        record = opened.record;
        releaseReservedProjectId = opened.releaseReservedProjectId;
        await applyQuickStartTemplate(record.handle, locale);
        await this.persistUpdate((current) => [...current, record!.entry]);
        this.failedWarmupByDir.delete(entry.dirName);
        this.records.set(record.projectId, record);
        await this.notifyProjectOpened(record);
        return record.projectId;
      } catch (err) {
        if (record) {
          this.records.delete(record.projectId);
          await closeProject(record.handle, this.chatHub, this.rpcLogger).catch(() => {});
        }
        await fsPort?.destroy().catch(() => {});
        if (isQuotaExceededError(err)) {
          throw new RpcAppError(
            RpcErrorCode.AppInvalidState,
            "Browser storage quota exceeded while creating project",
            { code: PROJECT_ZIP_ERROR_CODES.QUOTA_EXCEEDED },
          );
        }
        throw err;
      } finally {
        releaseReservedProjectId?.();
        this.reservedNames.delete(displayName);
        this.reservedDirs.delete(dirName);
      }
    })();
    this.pendingCreates.add(task);
    try {
      return await task;
    } finally {
      this.pendingCreates.delete(task);
    }
  }

  private async installArchive(
    archive: SafeZipArchive,
    baseName: string,
    options?: { syncConfigName?: boolean },
  ): Promise<{ projectRoot: string; projectId: string; name: string }> {
    if (this.closing) {
      throw new Error("Browser project registry is closing");
    }
    const { displayName, dirName } = await this.reserveInstallTarget(baseName);
    const storeKeyPrefix = `${storageScope()}projects/${dirName}`;
    let fsPort: OpfsFsPort | undefined;
    let record: ProjectRecord | undefined;
    let releaseReservedProjectId: (() => void) | undefined;
    try {
      fsPort = await OpfsFsPort.open(storeKeyPrefix);
      await extractMarketplaceProjectArchive(archive, fsPort);
      const entry: RegistryEntry = {
        id: "",
        name: displayName,
        dirName,
        createdAt: Date.now(),
        lastOpened: new Date().toISOString(),
      };
      const opened = await this.doOpen(entry, { fsPort, deferPublish: true });
      record = opened.record;
      releaseReservedProjectId = opened.releaseReservedProjectId;
      if (options?.syncConfigName) {
        const currentConfig = record.handle.project.config.get();
        if (currentConfig.name !== displayName) {
          await record.handle.project.config.write({ ...currentConfig, name: displayName });
        }
      }
      const finalName = record.handle.project.getName();
      record.entry = { ...record.entry, name: finalName };
      await this.persistUpdate((current) => [...current, record!.entry]);
      this.failedWarmupByDir.delete(entry.dirName);
      this.records.set(record.projectId, record);
      await this.notifyProjectOpened(record);
      return {
        projectRoot: record.handle.project.rootPath,
        projectId: record.projectId,
        name: finalName,
      };
    } catch (err) {
      if (record) {
        this.records.delete(record.projectId);
        await closeProject(record.handle, this.chatHub, this.rpcLogger).catch(() => {});
      }
      await fsPort?.destroy().catch(() => {});
      if (isQuotaExceededError(err)) {
        throw new RpcAppError(
          RpcErrorCode.AppInvalidState,
          "Browser storage quota exceeded while installing project",
          { code: PROJECT_ZIP_ERROR_CODES.QUOTA_EXCEEDED },
        );
      }
      throw err;
    } finally {
      releaseReservedProjectId?.();
      this.reservedNames.delete(displayName);
      this.reservedDirs.delete(dirName);
    }
  }

  async installFromZip(zipBytes: Uint8Array): Promise<{ projectRoot: string; projectId: string }> {
    const archive = parseMarketplaceProjectZip(zipBytes, { skipEntry: isBrowserIgnoredProjectEntry });
    const baseName = normalizeProjectDisplayName(archive.folderName) || "project";
    const { projectRoot, projectId } = await this.installArchive(archive, baseName, {
      syncConfigName: true,
    });
    return { projectRoot, projectId };
  }

  async importFromZip(
    zipBytes: Uint8Array,
    options?: { filename?: string },
  ): Promise<{ projectRoot: string; projectId: string; name: string }> {
    const archive = parseLocalProjectZip(zipBytes, { skipEntry: isBrowserIgnoredProjectEntry });
    const baseName =
      normalizeProjectDisplayName(archive.projectName ?? "") ||
      normalizeProjectDisplayName(archive.folderName) ||
      deriveNameFromZipFilename(options?.filename) ||
      "project";
    return this.installArchive(archive, baseName, { syncConfigName: true });
  }

  async createFromCloudSpace(
    rawBaseName: string,
    preHydrate: (target: CloudSpacePreHydrateTarget) => Promise<void>,
  ): Promise<{ projectRoot: string; projectId: string; name: string }> {
    if (this.closing) {
      throw new Error("Browser project registry is closing");
    }
    const baseName = normalizeProjectDisplayName(rawBaseName) || "project";
    const task = (async () => {
      const { displayName, dirName } = await this.reserveInstallTarget(baseName);
      const storeKeyPrefix = `${storageScope()}projects/${dirName}`;
      let fsPort: OpfsFsPort | undefined;
      let record: ProjectRecord | undefined;
      let releaseReservedProjectId: (() => void) | undefined;
      let preReservedId: string | undefined;
      try {
        let localProjectId = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
        while (
          !isValidProjectId(localProjectId) ||
          this.isProjectIdConflict(localProjectId, dirName)
        ) {
          localProjectId = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
        }
        this.reservedProjectIds.add(localProjectId);
        preReservedId = localProjectId;

        fsPort = await OpfsFsPort.open(storeKeyPrefix);
        await preHydrate({ fsPort, dirName, localProjectId, displayName });

        this.reservedProjectIds.delete(localProjectId);
        preReservedId = undefined;

        const entry: RegistryEntry = {
          id: "",
          name: displayName,
          dirName,
          createdAt: Date.now(),
          lastOpened: new Date().toISOString(),
        };
        const opened = await this.doOpen(entry, { fsPort, deferPublish: true });
        record = opened.record;
        releaseReservedProjectId = opened.releaseReservedProjectId;
        const finalName = record.handle.project.getName();
        record.entry = { ...record.entry, name: finalName };
        await this.persistUpdate((current) => [...current, record!.entry]);
        this.failedWarmupByDir.delete(entry.dirName);
        this.records.set(record.projectId, record);
        await this.notifyProjectOpened(record);
        return {
          projectRoot: record.handle.project.rootPath,
          projectId: record.projectId,
          name: finalName,
        };
      } catch (err) {
        if (record) {
          this.records.delete(record.projectId);
          await closeProject(record.handle, this.chatHub, this.rpcLogger).catch(() => {});
        }
        if (this.onProjectDeleted) {
          await Promise.resolve(this.onProjectDeleted(dirName)).catch(() => {});
        }
        await fsPort?.destroy().catch(() => {});
        if (isQuotaExceededError(err)) {
          throw new RpcAppError(
            RpcErrorCode.AppInvalidState,
            "Browser storage quota exceeded while pulling cloud space",
            { code: PROJECT_ZIP_ERROR_CODES.QUOTA_EXCEEDED },
          );
        }
        throw err;
      } finally {
        if (preReservedId !== undefined) {
          this.reservedProjectIds.delete(preReservedId);
        }
        releaseReservedProjectId?.();
        this.reservedNames.delete(displayName);
        this.reservedDirs.delete(dirName);
      }
    })();
    this.pendingCreates.add(task);
    try {
      return await task;
    } finally {
      this.pendingCreates.delete(task);
    }
  }

  private async notifyProjectOpened(record: ProjectRecord): Promise<void> {
    if (!this.onProjectOpened) return;
    try {
      await this.onProjectOpened(record);
    } catch (err) {
      this.logger.warn({ err, projectId: record.projectId }, "onProjectOpened hook failed");
    }
  }

  private ensureOpen(entry: RegistryEntry): Promise<ProjectRecord> {
    if (this.closing) {
      return Promise.reject(new Error("Browser project registry is closing"));
    }
    const existing = entry.id === "" ? undefined : this.records.get(entry.id);
    if (existing && existing.entry.dirName === entry.dirName) {
      existing.entry.lastOpened = new Date().toISOString();
      return Promise.resolve(existing);
    }
    const pending = this.pendingOpens.get(entry.dirName);
    if (pending) return pending;
    const removal = this.removing.get(entry.dirName);
    const open = (): Promise<ProjectRecord> => {
      if (
        entry.id !== "" &&
        (this.pendingDeletes.has(entry.dirName) ||
          !this.entries.some((candidate) => candidate.dirName === entry.dirName))
      ) {
        return Promise.reject(new Error(`Project directory "${entry.dirName}" was removed`));
      }
      return this.doOpen(entry).then((res) => res.record);
    };
    const openPromise = removal ? removal.done.then(open) : open();
    const tracked = openPromise.then(
      (record) => {
        this.pendingOpens.delete(entry.dirName);
        return record;
      },
      (err) => {
        this.pendingOpens.delete(entry.dirName);
        throw err;
      },
    );
    this.pendingOpens.set(entry.dirName, tracked);
    return tracked;
  }

  private isProjectIdConflict(projectId: string, selfDirName: string): boolean {
    if (this.records.has(projectId) || this.reservedProjectIds.has(projectId)) {
      return true;
    }
    for (const [dirName, id] of this.failedWarmupByDir) {
      if (id === projectId && dirName !== selfDirName) return true;
    }
    return false;
  }

  private async doOpen(
    entry: RegistryEntry,
    options?: { fsPort?: OpfsFsPort; deferPublish?: boolean },
  ): Promise<{ record: ProjectRecord; releaseReservedProjectId?: () => void }> {
    const projectRoot = `/${storageScope()}projects/${entry.dirName}`;
    const storeKeyPrefix = `${storageScope()}projects/${entry.dirName}`;
    const fsPort = options?.fsPort ?? (await OpfsFsPort.open(storeKeyPrefix));
    const handle = await openProject(this.host.ctx, {
      projectRoot,
      projectName: entry.name,
      runConfig: this.fanout.defaults(),
      storage: createStoragePlugin({ fsPort }),
      plugins: (builtin) => builtin.filter((plugin) => plugin.name !== "mcp"),
    });
    let rpc: RpcRegistry;
    let projectId: string;
    let reservedId: string | undefined;
    let record: ProjectRecord;
    let handoffReservedId = false;
    try {
      rpc = await attachProjectRpc<Extra>(handle, {
        chatHub: this.chatHub,
        groups: this.groups,
        channels: this.channels,
        ...(this.config !== undefined ? { config: this.config } : {}),
      });
      projectId = handle.project.projectId;
      while (!isValidProjectId(projectId) || this.isProjectIdConflict(projectId, entry.dirName)) {
        const invalid = !isValidProjectId(projectId);
        const newId = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
        await handle.project.regenerateProjectId(newId);
        this.logger.warn(
          { originalId: projectId, newId },
          invalid ? "project id invalid, regenerated" : "project id conflict, regenerated",
        );
        projectId = newId;
      }
      this.reservedProjectIds.add(projectId);
      reservedId = projectId;
      const resolvedName = options?.deferPublish ? entry.name : handle.project.getName();
      record = {
        projectId,
        entry: { ...entry, id: projectId, name: resolvedName, lastOpened: new Date().toISOString() },
        handle,
        fsPort,
        rpc,
      };

      const recordRef = record;
      handle.ctx.on("project/updated", async () => {
        if (this.records.get(projectId) !== recordRef) return;
        try {
          let updatedEntry: RegistryEntry | undefined;
          await this.persistUpdate((current) => {
            if (this.records.get(projectId) !== recordRef) return null;
            const persistedIndex = current.findIndex((candidate) => candidate.dirName === entry.dirName);
            if (persistedIndex < 0) return null;
            const latestName = handle.project.getName();
            const nextEntry: RegistryEntry = {
              ...current[persistedIndex],
              id: projectId,
              name: latestName,
            };
            updatedEntry = nextEntry;
            const next = [...current];
            next[persistedIndex] = nextEntry;
            return next;
          });
          if (updatedEntry && this.records.get(projectId) === recordRef) {
            recordRef.entry = updatedEntry;
          }
        } catch (err) {
          this.logger.warn({ err, projectId }, "failed to persist updated project name to registry");
        }
      });

      if (options?.deferPublish) {
        handoffReservedId = true;
        const idToRelease = reservedId;
        return {
          record,
          releaseReservedProjectId: () => {
            this.reservedProjectIds.delete(idToRelease);
          },
        };
      }
      await this.persistUpdate((current) => {
        const persistedIndex = current.findIndex((candidate) => candidate.dirName === entry.dirName);
        if (persistedIndex < 0) return null;
        const next = [...current];
        next[persistedIndex] = record.entry;
        return next;
      });
      this.failedWarmupByDir.delete(entry.dirName);
      this.records.set(projectId, record);
      await this.notifyProjectOpened(record);
    } catch (err) {
      await handle.fiber.dispose();
      throw err;
    } finally {
      if (reservedId !== undefined && !handoffReservedId) {
        this.reservedProjectIds.delete(reservedId);
      }
    }
    return { record };
  }

  get(projectId: string): ProjectRecord | undefined {
    return this.records.get(projectId);
  }

  has(projectId: string): boolean {
    return this.records.has(projectId);
  }

  list(): string[] {
    return [...this.records.keys()];
  }

  listRecords(): ProjectRecord[] {
    return [...this.records.values()];
  }

  private toProjectInfo(record: ProjectRecord): RpcProjectInfo {
    return {
      id: record.projectId,
      name: record.handle.project.getName(),
      rootPath: record.handle.project.rootPath,
      lastOpened: record.entry.lastOpened,
    };
  }

  listInfo(): RpcProjectInfo[] {
    return [...this.records.values()]
      .map((record) => this.toProjectInfo(record))
      .sort((a, b) => (b.lastOpened ?? "").localeCompare(a.lastOpened ?? ""));
  }

  getInfo(projectId: string): RpcProjectInfo | undefined {
    const record = this.records.get(projectId);
    return record ? this.toProjectInfo(record) : undefined;
  }

  private resolveDirNameForProject(projectId: string): string | undefined {
    const record = this.records.get(projectId);
    if (record) return record.entry.dirName;
    const entry = this.entries.find((candidate) => candidate.id === projectId);
    if (entry) return entry.dirName;
    for (const [dirName, id] of this.failedWarmupByDir) {
      if (id === projectId) return dirName;
    }
    for (const [dirName, op] of this.removing) {
      if (op.projectId === projectId) return dirName;
    }
    return undefined;
  }

  private isDirClaimedByOtherProject(dirName: string, projectId: string): boolean {
    if (this.reservedDirs.has(dirName) || this.pendingOpens.has(dirName)) {
      return true;
    }
    for (const record of this.records.values()) {
      if (record.entry.dirName === dirName && record.projectId !== projectId) return true;
    }
    for (const entry of this.entries) {
      if (entry.dirName === dirName && entry.id !== projectId) return true;
    }
    return false;
  }

  async remove(projectId: string): Promise<void> {
    const record = this.records.get(projectId);
    if (!record) {
      for (const [dirName, id] of this.failedWarmupByDir) {
        if (id === projectId) this.failedWarmupByDir.delete(dirName);
      }
      await this.persistUpdate((current) => current.filter((entry) => entry.id !== projectId));
      return;
    }
    const { dirName } = record.entry;
    const existing = this.removing.get(dirName);
    if (existing) {
      if (existing.kind === "remove") {
        return existing.outcome as Promise<void>;
      }
      await existing.done;
      return;
    }
    let releaseDone!: () => void;
    const done = new Promise<void>((resolve) => {
      releaseDone = resolve;
    });
    const outcome = (async (): Promise<void> => {
      this.records.delete(projectId);
      const write = await this.persistUpdate((current) =>
        current.filter((entry) => entry.id !== projectId),
      ).then(
        () => ({ ok: true as const, err: undefined }),
        (err: unknown) => ({ ok: false as const, err }),
      );
      try {
        await closeProject(record.handle, this.chatHub, this.rpcLogger);
      } catch (closeErr) {
        if (write.ok) throw closeErr;
        this.logger.error({ projectId, err: closeErr }, "project close failed after a failed registry write");
      }
      if (!write.ok) throw write.err;
    })();
    const op: RemovingOperation = { kind: "remove", projectId, done, outcome };
    this.removing.set(dirName, op);
    try {
      await outcome;
    } finally {
      releaseDone();
      if (this.removing.get(dirName) === op) {
        this.removing.delete(dirName);
      }
    }
  }

  async delete(projectId: string): Promise<DeleteProjectResult> {
    if (!projectId) return {};
    let resolvedDirName: string | undefined;
    for (;;) {
      if (this.closing) {
        throw new Error("Browser project registry is closing");
      }
      const liveDir = this.resolveDirNameForProject(projectId);
      let targetDir = liveDir;
      if (!targetDir && resolvedDirName) {
        if (this.isDirClaimedByOtherProject(resolvedDirName, projectId)) {
          return {};
        }
        targetDir = resolvedDirName;
      }
      if (!targetDir) {
        return {};
      }
      resolvedDirName = targetDir;
      const existing = this.removing.get(targetDir);
      if (existing) {
        if (existing.kind === "delete") {
          return existing.outcome as Promise<DeleteProjectResult>;
        }
        await existing.done;
        continue;
      }
      let releaseDone!: () => void;
      const done = new Promise<void>((resolve) => {
        releaseDone = resolve;
      });
      const outcome = this.runDelete(projectId, targetDir);
      const op: RemovingOperation = { kind: "delete", projectId, done, outcome };
      this.removing.set(targetDir, op);
      try {
        return await outcome;
      } finally {
        releaseDone();
        if (this.removing.get(targetDir) === op) {
          this.removing.delete(targetDir);
        }
      }
    }
  }

  private async runDelete(projectId: string, dirName: string): Promise<DeleteProjectResult> {
    const pendingOpen = this.pendingOpens.get(dirName);
    if (pendingOpen) {
      await pendingOpen.catch(() => undefined);
    }
    const directRecord = this.records.get(projectId);
    const matchedByDir =
      directRecord ??
      (pendingOpen
        ? [...this.records.values()].find((candidate) => candidate.entry.dirName === dirName)
        : undefined);
    const record = matchedByDir;
    if (record) {
      this.records.delete(record.projectId);
    }
    this.records.delete(projectId);
    this.failedWarmupByDir.delete(dirName);

    if (record) {
      try {
        await closeProject(record.handle, this.chatHub, this.rpcLogger);
      } catch (closeErr) {
        this.logger.error({ projectId, dirName, err: closeErr }, "project close failed during delete");
      }
    }
    if (this.onProjectBeforeDelete) {
      await Promise.resolve(this.onProjectBeforeDelete(dirName, projectId)).catch((err) => {
        this.logger.warn({ projectId, dirName, err }, "pre-delete drain hook failed");
      });
    }

    let destroyErr: unknown;
    let destroyed = false;
    try {
      await this.destroyProjectDir(record?.fsPort, dirName);
      destroyed = true;
    } catch (err) {
      destroyErr = err;
    }

    if (destroyed) {
      await this.persistState((currentProjects, currentPending) => {
        const nextProjects = currentProjects.filter(
          (entry) => entry.id !== projectId && entry.dirName !== dirName,
        );
        const nextPending = currentPending.filter((dir) => dir !== dirName);
        if (
          nextProjects.length === currentProjects.length &&
          nextPending.length === currentPending.length
        ) {
          return null;
        }
        return { projects: nextProjects, pendingDeletes: nextPending };
      });
      return {};
    }

    try {
      await this.persistState((currentProjects, currentPending) => ({
        projects: currentProjects.filter(
          (entry) => entry.id !== projectId && entry.dirName !== dirName,
        ),
        pendingDeletes: currentPending.includes(dirName)
          ? [...currentPending]
          : [...currentPending, dirName],
      }));
      this.logger.warn(
        { projectId, dirName, err: destroyErr },
        "OPFS directory removal deferred to next startup",
      );
      return { cleanupDeferred: true };
    } catch (persistErr) {
      this.logger.error(
        { projectId, dirName, err: persistErr, destroyErr },
        "failed to persist pending delete after OPFS directory removal failed",
      );
      throw destroyErr;
    }
  }

  async removeAll(): Promise<void> {
    const ids = this.list();
    const results = await Promise.allSettled(ids.map((id) => this.remove(id)));
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected") {
        this.logger.error({ projectId: ids[index], err: result.reason }, "failed to remove project");
      }
    }
  }

  closeAll(): Promise<void> {
    if (this.closeAllPromise) return this.closeAllPromise;
    this.closing = true;
    this.closeAllPromise = (async () => {
      await Promise.allSettled([
        ...this.pendingOpens.values(),
        ...this.pendingCreates.values(),
        ...[...this.removing.values()].map((op) => op.done),
        this.persistChain,
      ]);
      const records = [...this.records.values()];
      this.records.clear();
      const results = await Promise.allSettled(
        records.map((record) => closeProject(record.handle, this.chatHub, this.rpcLogger)),
      );
      for (const [index, result] of results.entries()) {
        if (result.status === "rejected") {
          this.logger.error(
            { projectId: records[index].projectId, err: result.reason },
            "failed to close project during shutdown",
          );
        }
      }
      await this.persistChain.catch(() => {});
    })();
    return this.closeAllPromise;
  }
}
