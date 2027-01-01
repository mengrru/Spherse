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

interface RegistryFile {
  projects: RegistryEntry[];
}

export interface ProjectRecord {
  projectId: string;
  entry: RegistryEntry;
  handle: OpenProjectHandle;
  fsPort: OpfsFsPort;
  rpc: RpcRegistry;
}

export interface BrowserProjectRegistryOptions<Extra extends object = object> {
  chatHub: ProjectChatHub;
  fanout: RunConfigFanout;
  groups: ReadonlyArray<AnyRpcGroup>;
  channels?: ReadonlyArray<AnyRpcChannel>;
  config?: Extra;
  logger?: RpcLogger;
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
  private readonly records = new Map<string, ProjectRecord>();
  private readonly pendingOpens = new Map<string, Promise<ProjectRecord>>();
  private readonly pendingCreates = new Set<Promise<unknown>>();
  private readonly removing = new Map<string, Promise<void>>();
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

  constructor(logger: Logger, host: AgentHost, options: BrowserProjectRegistryOptions<Extra>) {
    this.logger = logger;
    this.host = host;
    this.chatHub = options.chatHub;
    this.fanout = options.fanout;
    this.groups = options.groups;
    this.channels = options.channels ?? [];
    this.config = options.config;
    this.rpcLogger = options.logger;
  }

  async load(): Promise<void> {
    const file = await readOpfsJson<RegistryFile>(REGISTRY_FILE, { projects: [] });
    this.entries = Array.isArray(file.projects) ? file.projects : [];
    await this.warmup();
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

  private persistUpdate(
    updater: (current: readonly RegistryEntry[]) => RegistryEntry[] | null,
  ): Promise<void> {
    const run = this.persistChain.then(async () => {
      const next = updater(this.entries);
      if (next === null) return;
      await writeOpfsJson(REGISTRY_FILE, { projects: next });
      this.entries = next;
    });
    this.persistChain = run.catch(() => {});
    return run;
  }

  private isDirNameTaken(dirName: string): boolean {
    return (
      this.entries.some((entry) => entry.dirName === dirName) ||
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
    const existingByName = this.entries.find((entry) => {
      const liveName = this.records.get(entry.id)?.handle.project.getName() ?? entry.name;
      return liveName === trimmed;
    });
    if (existingByName) {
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
    const open = (): Promise<ProjectRecord> => this.doOpen(entry).then((res) => res.record);
    const openPromise = removal ? removal.then(open) : open();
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
    if (existing) return existing;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    this.removing.set(dirName, barrier);
    try {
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
    } finally {
      releaseBarrier();
      if (this.removing.get(dirName) === barrier) {
        this.removing.delete(dirName);
      }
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
        ...this.removing.values(),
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
