import type {
  CloudCommitOp,
  CloudFileEntry,
  CloudPresignUploadItem,
  CloudSpaceRole,
  CloudSyncQuota,
} from "@spherse/contracts";
import { isMissingFileError, type FsPort, type FsWatchEvent } from "@spherse/storage";
import { CloudSyncHttpError, type CloudSyncClient } from "./cloud-client.js";
import { randomId, sha256Hex } from "./hash.js";
import { FileMergerRegistry } from "./mergers.js";
import {
  buildConflictPath,
  classifySyncPath,
  extractAgentSlugFromMemoryPath,
  isAgentProfilePath,
  isProjectConfigPath,
  normalizeSyncRelPath,
  sanitizeCloudSpaceName,
  shouldTraverseSyncDir,
} from "./path.js";
import { canonicalizeProjectYamlForSync, injectLocalProjectId } from "./project-yaml.js";
import {
  planThreeWaySync,
  type LocalFileSnapshot,
  type ReconcileAction,
  type RemoteFileSnapshot,
} from "./reconcile.js";
import {
  DEFAULT_MAX_FILE_BYTES,
  EMPTY_FILE_SHA256,
  MAX_COMMIT_OPS,
  MAX_COMMIT_PENDING_BLOBS,
  MAX_PRESIGN_BATCH_SIZE,
  type ConflictResolutionChoice,
  type PathMutex,
  type PendingConflict,
  type SkippedOversizedFile,
  type SyncBaseline,
  type SyncCycleResult,
  type SyncPhase,
  type SyncReloadHooks,
  type SyncStateStore,
  type SyncStatusSnapshot,
} from "./types.js";

const DEFAULT_TRANSFER_CONCURRENCY = 4;
const DEFAULT_MAX_CAS_RETRIES = 3;
const DEFAULT_ECHO_TTL_MS = 2_000;
const RACY_CLEAN_WINDOW_MS = 2_000;

interface EchoSuppressionEntry {
  deleted: boolean;
  sha256: string | null;
  expiresAt: number;
}

export interface SpaceSyncEngineOptions {
  fsPort: FsPort;
  fileWriteMutex: PathMutex;
  stateStore: SyncStateStore;
  cloudClient: CloudSyncClient;
  reloadHooks: SyncReloadHooks;
  mergers?: FileMergerRegistry;
  maxFileBytes?: number;
  transferConcurrency?: number;
  maxCasRetries?: number;
  echoTtlMs?: number;
  now?: () => number;
  onStatusChange?: (status: SyncStatusSnapshot) => void;
}

function parentDir(relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  return idx === -1 ? "" : relPath.slice(0, idx);
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const concurrency = Math.max(1, Math.min(limit, items.length));
  let cursor = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      await worker(items[idx]);
    }
  });
  await Promise.all(workers);
}

function emptyBaseline(
  spaceId: string,
  spaceName: string,
  role: CloudSpaceRole,
  deviceId: string,
): SyncBaseline {
  return {
    version: 1,
    generation: 1,
    cloudSpaceId: spaceId,
    cloudSpaceName: spaceName,
    deviceId,
    role,
    lastSyncedRevision: 0,
    files: {},
    inProgressPulls: {},
    pendingConflicts: [],
    skippedOversized: [],
  };
}

export class SpaceSyncEngine {
  private readonly fsPort: FsPort;
  private readonly mutex: PathMutex;
  private readonly stateStore: SyncStateStore;
  private readonly cloud: CloudSyncClient;
  private readonly reloadHooks: SyncReloadHooks;
  private readonly mergers: FileMergerRegistry;
  private readonly maxFileBytes: number;
  private readonly transferConcurrency: number;
  private readonly maxCasRetries: number;
  private readonly echoTtlMs: number;
  private readonly now: () => number;
  private readonly onStatusChange?: (status: SyncStatusSnapshot) => void;

  private baseline: SyncBaseline | null = null;
  private loaded = false;
  private phase: SyncPhase = "unbound";
  private quota: CloudSyncQuota | null = null;
  private lastError: { code: string; message: string } | null = null;
  private activeCycle: Promise<SyncCycleResult> | null = null;
  private activeAbort: AbortController | null = null;
  private readonly recentlyPulled = new Map<string, EchoSuppressionEntry>();

  constructor(options: SpaceSyncEngineOptions) {
    this.fsPort = options.fsPort;
    this.mutex = options.fileWriteMutex;
    this.stateStore = options.stateStore;
    this.cloud = options.cloudClient;
    this.reloadHooks = options.reloadHooks;
    this.mergers = options.mergers ?? new FileMergerRegistry();
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.transferConcurrency = options.transferConcurrency ?? DEFAULT_TRANSFER_CONCURRENCY;
    this.maxCasRetries = options.maxCasRetries ?? DEFAULT_MAX_CAS_RETRIES;
    this.echoTtlMs = options.echoTtlMs ?? DEFAULT_ECHO_TTL_MS;
    this.now = options.now ?? (() => Date.now());
    this.onStatusChange = options.onStatusChange;
  }

  async init(): Promise<SyncStatusSnapshot> {
    if (!this.loaded) {
      this.baseline = await this.stateStore.load();
      this.loaded = true;
      this.phase = this.baseline ? "idle" : "unbound";
      this.emitStatus();
    }
    return this.getStatus();
  }

  getStatus(): SyncStatusSnapshot {
    return {
      phase: this.phase,
      cloudSpaceId: this.baseline?.cloudSpaceId ?? null,
      cloudSpaceName: this.baseline?.cloudSpaceName ?? null,
      role: this.baseline?.role ?? null,
      lastSyncedRevision: this.baseline?.lastSyncedRevision ?? 0,
      lastSyncedAt: this.baseline?.lastSyncedAt ?? null,
      pendingConflicts: this.baseline ? [...this.baseline.pendingConflicts] : [],
      skippedOversized: this.baseline ? [...this.baseline.skippedOversized] : [],
      quota: this.quota,
      lastError: this.lastError,
    };
  }

  abort(): void {
    this.activeAbort?.abort();
  }

  async abortAndWait(): Promise<void> {
    this.abort();
    await this.waitForActiveCycle();
  }

  async shouldTriggerSyncForFsEvent(event: FsWatchEvent): Promise<boolean> {
    if (!this.baseline || this.phase === "paused_deleted" || this.phase === "paused_forbidden") {
      return false;
    }
    const relPath = normalizeSyncRelPath(event.relPath);
    if (classifySyncPath(relPath) !== "sync") {
      return false;
    }
    const st = await this.fsPort.stat(relPath);
    if (event.kind === "add" && st?.isDirectory) {
      return false;
    }
    const suppressed = this.recentlyPulled.get(relPath);
    if (suppressed) {
      if (this.now() > suppressed.expiresAt) {
        this.recentlyPulled.delete(relPath);
      } else if (suppressed.deleted && st === null) {
        return false;
      } else if (!suppressed.deleted && st?.isFile && suppressed.sha256) {
        const currentSha = await this.computeLocalSyncSha(relPath);
        if (currentSha === suppressed.sha256) {
          return false;
        }
      }
    }
    return true;
  }

  async bindNewSpace(spaceName?: string, signal?: AbortSignal): Promise<SyncCycleResult> {
    await this.init();
    await this.waitForActiveCycle();
    const resolvedName =
      sanitizeCloudSpaceName(spaceName ?? this.reloadHooks.getProjectName()) ?? "Space";
    const created = await this.cloud.createSpace(resolvedName, signal);
    const baseline = emptyBaseline(
      created.space.id,
      created.space.name,
      created.space.role,
      randomId(),
    );
    await this.persistBaseline(baseline);
    this.phase = "idle";
    this.lastError = null;
    this.emitStatus();
    return this.syncNow(signal);
  }

  async bindExistingSpace(spaceId: string, signal?: AbortSignal): Promise<SyncCycleResult> {
    await this.init();
    await this.waitForActiveCycle();
    const detail = await this.cloud.getSpace(spaceId, signal);
    this.quota = detail.quota;
    const baseline = emptyBaseline(
      detail.space.id,
      detail.space.name,
      detail.space.role,
      randomId(),
    );
    await this.persistBaseline(baseline);
    this.phase = "idle";
    this.lastError = null;
    this.emitStatus();
    return this.syncNow(signal);
  }

  async unbind(): Promise<void> {
    this.abort();
    await this.waitForActiveCycle();
    await this.stateStore.clear();
    this.baseline = null;
    this.loaded = true;
    this.phase = "unbound";
    this.lastError = null;
    this.recentlyPulled.clear();
    this.emitStatus();
  }

  async deleteCloudSpaceAndUnbind(signal?: AbortSignal): Promise<void> {
    await this.init();
    this.abort();
    await this.waitForActiveCycle();
    const spaceId = this.baseline?.cloudSpaceId;
    if (spaceId) {
      await this.cloud.deleteSpace(spaceId, signal);
    }
    await this.unbind();
  }

  async resolveConflict(
    canonicalPath: string,
    choice: ConflictResolutionChoice,
    signal?: AbortSignal,
  ): Promise<SyncCycleResult | null> {
    await this.init();
    await this.waitForActiveCycle();
    if (!this.baseline) return null;
    const conflict = this.baseline.pendingConflicts.find(
      (item) => item.canonicalPath === canonicalPath,
    );
    if (!conflict) return null;

    let appliedLocal = false;
    if (choice === "keep-local") {
      const conflictBytes = await this.readBytesOrNull(conflict.conflictPath);
      if (conflictBytes !== null && !(await this.hasSymlinkInPath(canonicalPath))) {
        if (isProjectConfigPath(canonicalPath)) {
          const hydrated = injectLocalProjectId(
            conflictBytes,
            this.reloadHooks.getLocalProjectId(),
          );
          if (hydrated.ok && this.reloadHooks.applySyncedProjectConfig) {
            await this.reloadHooks.applySyncedProjectConfig(hydrated.yaml);
            appliedLocal = true;
          } else if (hydrated.ok) {
            await this.writeFileLocked(canonicalPath, hydrated.bytes);
            appliedLocal = true;
          } else {
            await this.writeFileLocked(canonicalPath, conflictBytes);
            appliedLocal = true;
          }
        } else {
          await this.writeFileLocked(canonicalPath, conflictBytes);
          appliedLocal = true;
        }
      }
    }

    await this.deleteFileLocked(conflict.conflictPath);
    this.baseline.pendingConflicts = this.baseline.pendingConflicts.filter(
      (item) => item.canonicalPath !== canonicalPath,
    );
    await this.persistBaseline(this.baseline);
    if (appliedLocal) {
      await this.triggerReloadHooks([canonicalPath]);
    }
    this.emitStatus();
    return this.syncNow(signal);
  }

  async syncNow(outerSignal?: AbortSignal): Promise<SyncCycleResult> {
    await this.init();
    if (!this.baseline) {
      throw new Error("Space is not bound to a cloud space");
    }
    if (this.activeCycle) {
      return this.activeCycle;
    }

    const controller = new AbortController();
    const onOuterAbort = (): void => controller.abort(outerSignal?.reason);
    if (outerSignal) {
      if (outerSignal.aborted) {
        controller.abort(outerSignal.reason);
      } else {
        outerSignal.addEventListener("abort", onOuterAbort, { once: true });
      }
    }
    this.activeAbort = controller;
    this.phase = "syncing";
    this.lastError = null;
    this.emitStatus();

    const run = this.executeSyncCycle(controller.signal)
      .then((result) => {
        if (this.phase === "syncing") {
          this.phase = "idle";
        }
        this.emitStatus();
        return result;
      })
      .catch((err: unknown) => {
        if (err instanceof CloudSyncHttpError) {
          if (err.status === 404 && err.code === "space_not_found") {
            this.phase = "paused_deleted";
          } else if (err.status === 403 && err.code === "forbidden") {
            this.phase = "paused_forbidden";
          } else {
            this.phase = "error";
          }
          this.lastError = { code: err.code, message: err.message };
        } else if (!controller.signal.aborted) {
          this.phase = "error";
          this.lastError = {
            code: "sync_failed",
            message: err instanceof Error ? err.message : String(err),
          };
        } else {
          this.phase = this.baseline ? "idle" : "unbound";
        }
        this.emitStatus();
        throw err;
      })
      .finally(() => {
        if (outerSignal) {
          outerSignal.removeEventListener("abort", onOuterAbort);
        }
        if (this.activeAbort === controller) {
          this.activeAbort = null;
        }
        if (this.activeCycle === run) {
          this.activeCycle = null;
        }
      });

    this.activeCycle = run;
    return run;
  }

  private async executeSyncCycle(signal: AbortSignal): Promise<SyncCycleResult> {
    const aggregate: SyncCycleResult = {
      pulled: [],
      pushed: [],
      deletedLocal: [],
      deletedRemote: [],
      conflicts: [],
      merged: [],
      headRevision: this.baseline?.lastSyncedRevision ?? 0,
      skippedOversized: [],
    };

    for (let attempt = 0; attempt <= this.maxCasRetries; attempt += 1) {
      if (signal.aborted) throw new Error("Sync aborted");
      const baseline = this.baseline;
      if (!baseline) throw new Error("Space unbound during sync");

      const { remoteMap, headRevision, role, resetRequired } = await this.fetchFullRemoteState(
        baseline,
        signal,
      );
      baseline.role = role;

      const prevInterrupted = new Set(Object.keys(baseline.inProgressPulls));

      const scan = await this.scanLocalFiles(baseline);
      baseline.skippedOversized = scan.skippedOversized;
      aggregate.skippedOversized = scan.skippedOversized;

      const actions = planThreeWaySync({
        baseline: baseline.files,
        local: scan.files,
        remote: remoteMap,
        inProgressPulls: baseline.inProgressPulls,
        skippedPaths: scan.skippedPaths,
        role,
      });

      const pullDeletes: Array<Extract<ReconcileAction, { kind: "pull_delete" }>> = [];
      const pullWrites: Array<Extract<ReconcileAction, { kind: "pull_write" }>> = [];
      const conflicts: Array<Extract<ReconcileAction, { kind: "conflict" }>> = [];
      const pushUpserts: Array<Extract<ReconcileAction, { kind: "push_upsert" }>> = [];
      const pushDeletes: Array<Extract<ReconcileAction, { kind: "push_delete" }>> = [];

      for (const action of actions) {
        switch (action.kind) {
          case "converge":
            if (action.remote) {
              const loc = scan.files.get(action.path);
              baseline.files[action.path] = {
                sha256: action.remote.sha256,
                size: action.remote.size,
                revision: action.remote.revision,
                localMtime: loc?.mtime,
                localSize: loc?.rawSize,
              };
            } else {
              delete baseline.files[action.path];
            }
            delete baseline.inProgressPulls[action.path];
            break;
          case "pull_delete":
            pullDeletes.push(action);
            break;
          case "pull_write":
            pullWrites.push(action);
            break;
          case "conflict":
            conflicts.push(action);
            break;
          case "push_upsert":
            pushUpserts.push(action);
            break;
          case "push_delete":
            pushDeletes.push(action);
            break;
        }
      }

      const shasToDownload = new Set<string>();
      for (const pw of pullWrites) {
        if (pw.remote.size > 0 && pw.remote.sha256 !== EMPTY_FILE_SHA256) {
          shasToDownload.add(pw.remote.sha256);
        }
      }
      for (const cf of conflicts) {
        if (cf.remote.size > 0 && cf.remote.sha256 !== EMPTY_FILE_SHA256) {
          shasToDownload.add(cf.remote.sha256);
        }
      }

      const downloadedBlobs = await this.downloadMissingBlobs(
        baseline.cloudSpaceId,
        [...shasToDownload],
        signal,
      );
      if (signal.aborted) throw new Error("Sync aborted");

      if (pullWrites.length > 0 || conflicts.length > 0) {
        for (const pw of pullWrites) {
          baseline.inProgressPulls[pw.path] = pw.remote.sha256;
        }
        for (const cf of conflicts) {
          baseline.inProgressPulls[cf.path] = cf.remote.sha256;
        }
        await this.persistBaseline(baseline);
      }

      const existingLowerPaths = new Set<string>();
      for (const p of scan.files.keys()) existingLowerPaths.add(p.toLowerCase());
      for (const p of remoteMap.keys()) existingLowerPaths.add(p.toLowerCase());

      const pulledPathsThisPass: string[] = [];

      for (const del of pullDeletes) {
        if (signal.aborted) throw new Error("Sync aborted");
        const outcome = await this.applyPullDelete(del.path, del.expectedLocalSha);
        if (outcome === "deleted") {
          delete baseline.files[del.path];
          delete baseline.inProgressPulls[del.path];
          existingLowerPaths.delete(del.path.toLowerCase());
          aggregate.deletedLocal.push(del.path);
          pulledPathsThisPass.push(del.path);
        } else if (outcome === "local_modified") {
          const freshLocal = await this.readLocalSnapshot(del.path);
          if (freshLocal) {
            pushUpserts.push({ kind: "push_upsert", path: del.path, local: freshLocal });
          }
        } else if (outcome === "symlink_skipped") {
          delete baseline.inProgressPulls[del.path];
        }
      }

      const extraPushBytes = new Map<string, { bytes: Uint8Array; sha256: string }>();

      for (const pw of pullWrites) {
        if (signal.aborted) throw new Error("Sync aborted");
        const remoteBytes =
          pw.remote.size === 0 ? new Uint8Array(0) : downloadedBlobs.get(pw.remote.sha256);
        if (!remoteBytes) {
          throw new Error(`Missing downloaded blob ${pw.remote.sha256} for ${pw.path}`);
        }
        const applied = await this.applyPullWriteWithToctou(
          pw.path,
          remoteBytes,
          pw.remote,
          {
            skipToctou: prevInterrupted.has(pw.path),
            expectedPreSha: scan.files.get(pw.path)?.sha256 ?? null,
          },
          baseline,
          existingLowerPaths,
        );
        if (applied.skippedSymlink) {
          delete baseline.inProgressPulls[pw.path];
          continue;
        }
        if (applied.conflictCopy) {
          aggregate.conflicts.push(applied.conflictCopy.conflict);
          extraPushBytes.set(applied.conflictCopy.conflict.conflictPath, {
            bytes: applied.conflictCopy.bytes,
            sha256: applied.conflictCopy.sha256,
          });
        }
        if (applied.remoteWritten) {
          const statAfter = await this.fsPort.stat(pw.path);
          baseline.files[pw.path] = {
            sha256: pw.remote.sha256,
            size: pw.remote.size,
            revision: pw.remote.revision,
            localMtime: statAfter?.mtime,
            localSize: statAfter?.size,
          };
          aggregate.pulled.push(pw.path);
          pulledPathsThisPass.push(pw.path);
        } else {
          baseline.files[pw.path] = {
            sha256: pw.remote.sha256,
            size: pw.remote.size,
            revision: pw.remote.revision,
          };
        }
        delete baseline.inProgressPulls[pw.path];
      }

      for (const cf of conflicts) {
        if (signal.aborted) throw new Error("Sync aborted");
        const remoteBytes =
          cf.remote.size === 0 ? new Uint8Array(0) : downloadedBlobs.get(cf.remote.sha256);
        if (!remoteBytes) {
          throw new Error(`Missing downloaded blob ${cf.remote.sha256} for ${cf.path}`);
        }
        const outcome = await this.applyConflict(
          cf.path,
          remoteBytes,
          cf.remote,
          baseline,
          existingLowerPaths,
        );
        if (outcome.kind === "symlink_skipped") {
          delete baseline.inProgressPulls[cf.path];
          continue;
        }
        if (outcome.conflictCopy) {
          aggregate.conflicts.push(outcome.conflictCopy.conflict);
          extraPushBytes.set(outcome.conflictCopy.conflict.conflictPath, {
            bytes: outcome.conflictCopy.bytes,
            sha256: outcome.conflictCopy.sha256,
          });
        }
        if (outcome.kind === "merged") {
          if (outcome.mergedSha !== cf.remote.sha256) {
            baseline.files[cf.path] = {
              sha256: cf.remote.sha256,
              size: cf.remote.size,
              revision: cf.remote.revision,
            };
            extraPushBytes.set(cf.path, {
              bytes: outcome.mergedBytes,
              sha256: outcome.mergedSha,
            });
          } else {
            const statAfter = await this.fsPort.stat(cf.path);
            baseline.files[cf.path] = {
              sha256: outcome.mergedSha,
              size: outcome.mergedBytes.byteLength,
              revision: cf.remote.revision,
              localMtime: statAfter?.mtime,
              localSize: statAfter?.size,
            };
          }
          aggregate.merged.push(cf.path);
          pulledPathsThisPass.push(cf.path);
        } else if (outcome.kind === "remote_invalid_kept_local") {
          baseline.files[cf.path] = {
            sha256: cf.remote.sha256,
            size: cf.remote.size,
            revision: cf.remote.revision,
          };
        } else {
          const statAfter = await this.fsPort.stat(cf.path);
          baseline.files[cf.path] = {
            sha256: cf.remote.sha256,
            size: cf.remote.size,
            revision: cf.remote.revision,
            localMtime: statAfter?.mtime,
            localSize: statAfter?.size,
          };
          aggregate.pulled.push(cf.path);
          pulledPathsThisPass.push(cf.path);
        }
        delete baseline.inProgressPulls[cf.path];
      }

      if (signal.aborted) throw new Error("Sync aborted");
      baseline.lastSyncedRevision = headRevision;
      baseline.inProgressPulls = {};
      baseline.pendingConflicts = baseline.pendingConflicts.filter((c) =>
        existingLowerPaths.has(c.conflictPath.toLowerCase()),
      );
      if (resetRequired) {
        for (const p of Object.keys(baseline.files)) {
          if (!remoteMap.has(p)) {
            delete baseline.files[p];
          }
        }
      }
      await this.persistBaseline(baseline);

      if (pulledPathsThisPass.length > 0) {
        await this.triggerReloadHooks(pulledPathsThisPass);
      }

      const pushMap = new Map<string, { bytes: Uint8Array; sha256: string }>();
      for (const pu of pushUpserts) {
        const bytes = await this.readSyncBytes(pu.path);
        if (bytes === null) continue;
        if (bytes.byteLength > this.maxFileBytes) continue;
        const sha = await sha256Hex(bytes);
        pushMap.set(pu.path, { bytes, sha256: sha });
      }
      for (const [p, entry] of extraPushBytes.entries()) {
        if (entry.bytes.byteLength <= this.maxFileBytes) {
          pushMap.set(p, entry);
        }
      }

      const deletePaths = pushDeletes
        .map((d) => d.path)
        .filter((p) => !pushMap.has(p));

      if (pushMap.size === 0 && deletePaths.length === 0) {
        baseline.lastSyncedAt = this.now();
        await this.persistBaseline(baseline);
        aggregate.headRevision = baseline.lastSyncedRevision;
        return aggregate;
      }

      if (baseline.role === "viewer") {
        baseline.lastSyncedAt = this.now();
        await this.persistBaseline(baseline);
        aggregate.headRevision = baseline.lastSyncedRevision;
        return aggregate;
      }

      try {
        await this.uploadAndCommitBatches(baseline, pushMap, deletePaths, aggregate, signal);
        baseline.lastSyncedAt = this.now();
        await this.persistBaseline(baseline);
        aggregate.headRevision = baseline.lastSyncedRevision;
        return aggregate;
      } catch (err) {
        if (
          err instanceof CloudSyncHttpError &&
          err.status === 409 &&
          err.code === "revision_conflict" &&
          attempt < this.maxCasRetries
        ) {
          continue;
        }
        throw err;
      }
    }

    throw new CloudSyncHttpError(
      409,
      "revision_conflict",
      "Exceeded maximum CAS retry attempts during sync",
    );
  }

  private async fetchFullRemoteState(
    baseline: SyncBaseline,
    signal: AbortSignal,
  ): Promise<{
    remoteMap: Map<string, RemoteFileSnapshot>;
    headRevision: number;
    role: CloudSpaceRole;
    resetRequired: boolean;
  }> {
    const entriesByPath = new Map<string, CloudFileEntry>();
    let since = baseline.lastSyncedRevision;
    let cursor: string | undefined;
    let headRevision = baseline.lastSyncedRevision;
    let role: CloudSpaceRole = baseline.role;
    let resetRequired = false;
    let resetRestarts = 0;

    for (;;) {
      const page = await this.cloud.getChanges(
        baseline.cloudSpaceId,
        { since, cursor },
        signal,
      );
      headRevision = page.headRevision;
      role = page.role;
      if (page.resetRequired) {
        if (!resetRequired && cursor !== undefined) {
          if (resetRestarts >= 2) {
            throw new CloudSyncHttpError(
              409,
              "reset_loop",
              "Cloud changes kept requiring reset mid-pagination",
            );
          }
          resetRestarts += 1;
          since = 0;
          cursor = undefined;
          entriesByPath.clear();
          resetRequired = true;
          continue;
        }
        resetRequired = true;
      }
      for (const entry of page.entries) {
        const prev = entriesByPath.get(entry.path);
        if (!prev || entry.revision >= prev.revision) {
          entriesByPath.set(entry.path, entry);
        }
      }
      if (!page.hasMore || !page.nextCursor) {
        break;
      }
      cursor = page.nextCursor;
    }

    const remoteMap = new Map<string, RemoteFileSnapshot>();
    if (!resetRequired) {
      for (const [path, file] of Object.entries(baseline.files)) {
        remoteMap.set(path, {
          path,
          sha256: file.sha256,
          size: file.size,
          revision: file.revision,
        });
      }
    }

    for (const entry of entriesByPath.values()) {
      if (entry.deleted) {
        remoteMap.delete(entry.path);
      } else {
        remoteMap.set(entry.path, {
          path: entry.path,
          sha256: entry.sha256 ?? EMPTY_FILE_SHA256,
          size: entry.sizeBytes,
          revision: entry.revision,
        });
      }
    }

    return { remoteMap, headRevision, role, resetRequired };
  }

  private async scanLocalFiles(baseline: SyncBaseline): Promise<{
    files: Map<string, LocalFileSnapshot>;
    skippedOversized: SkippedOversizedFile[];
    skippedPaths: Set<string>;
  }> {
    const files = new Map<string, LocalFileSnapshot>();
    const skippedOversized: SkippedOversizedFile[] = [];
    const skippedPaths = new Set<string>();
    const nowMs = this.now();

    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await this.fsPort.readdir(dir);
      } catch (err) {
        if (isMissingFileError(err)) return;
        throw err;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink) continue;
        const relPath = dir ? `${dir}/${entry.name}` : entry.name;
        const normalized = normalizeSyncRelPath(relPath);
        if (entry.isDirectory) {
          if (shouldTraverseSyncDir(normalized)) {
            await walk(normalized);
          }
          continue;
        }
        if (classifySyncPath(normalized) !== "sync") continue;

        const st = await this.fsPort.stat(normalized);
        if (!st || !st.isFile) continue;
        if (st.size > this.maxFileBytes) {
          skippedOversized.push({ path: normalized, sizeBytes: st.size });
          skippedPaths.add(normalized);
          continue;
        }

        const baseEntry = baseline.files[normalized];
        if (
          baseEntry &&
          baseEntry.localSize === st.size &&
          baseEntry.localMtime === st.mtime &&
          st.mtime > 0 &&
          Math.abs(nowMs - st.mtime) >= RACY_CLEAN_WINDOW_MS &&
          !baseline.inProgressPulls[normalized]
        ) {
          files.set(normalized, {
            path: normalized,
            sha256: baseEntry.sha256,
            size: baseEntry.size,
            mtime: st.mtime,
            rawSize: st.size,
          });
          continue;
        }

        const raw = await this.readBytesOrNull(normalized);
        if (raw === null) continue;
        let syncBytes: Uint8Array;
        if (isProjectConfigPath(normalized)) {
          const canonical = canonicalizeProjectYamlForSync(raw);
          if (!canonical.ok) {
            skippedPaths.add(normalized);
            continue;
          }
          syncBytes = canonical.bytes;
        } else {
          syncBytes = raw;
        }
        if (syncBytes.byteLength > this.maxFileBytes) {
          skippedOversized.push({ path: normalized, sizeBytes: syncBytes.byteLength });
          skippedPaths.add(normalized);
          continue;
        }
        const sha = await sha256Hex(syncBytes);
        files.set(normalized, {
          path: normalized,
          sha256: sha,
          size: syncBytes.byteLength,
          mtime: st.mtime,
          rawSize: st.size,
        });
      }
    };

    await walk("");
    return { files, skippedOversized, skippedPaths };
  }

  private async readSyncBytes(relPath: string): Promise<Uint8Array | null> {
    const raw = await this.readBytesOrNull(relPath);
    if (raw === null) return null;
    if (isProjectConfigPath(relPath)) {
      const canonical = canonicalizeProjectYamlForSync(raw);
      if (!canonical.ok) {
        return null;
      }
      return canonical.bytes;
    }
    return raw;
  }

  private async computeLocalSyncSha(relPath: string): Promise<string | null> {
    const bytes = await this.readSyncBytes(relPath);
    if (bytes === null) return null;
    return sha256Hex(bytes);
  }

  private async readLocalSnapshot(relPath: string): Promise<LocalFileSnapshot | null> {
    const st = await this.fsPort.stat(relPath);
    if (!st || !st.isFile) return null;
    const bytes = await this.readSyncBytes(relPath);
    if (bytes === null) return null;
    const sha = await sha256Hex(bytes);
    return {
      path: relPath,
      sha256: sha,
      size: bytes.byteLength,
      mtime: st.mtime,
      rawSize: st.size,
    };
  }

  private async readBytesOrNull(relPath: string): Promise<Uint8Array | null> {
    try {
      return await this.fsPort.readBinaryFile(relPath);
    } catch (err) {
      if (isMissingFileError(err)) return null;
      throw err;
    }
  }

  private async downloadMissingBlobs(
    spaceId: string,
    sha256s: string[],
    signal: AbortSignal,
  ): Promise<Map<string, Uint8Array>> {
    const out = new Map<string, Uint8Array>();
    for (let i = 0; i < sha256s.length; i += MAX_PRESIGN_BATCH_SIZE) {
      const chunk = sha256s.slice(i, i + MAX_PRESIGN_BATCH_SIZE);
      const presigned = await this.cloud.presignDownload(spaceId, chunk, signal);
      await runWithConcurrency(chunk, this.transferConcurrency, async (sha) => {
        const target = presigned.urls[sha];
        if (!target) {
          throw new CloudSyncHttpError(404, "blob_not_found", `Missing presigned URL for ${sha}`);
        }
        const bytes = await this.cloud.downloadBlob(target.downloadUrl, sha, signal);
        out.set(sha, bytes);
      });
    }
    return out;
  }

  private async applyPullDelete(
    relPath: string,
    expectedLocalSha: string,
  ): Promise<"deleted" | "local_modified" | "symlink_skipped"> {
    return this.mutex.run(relPath, async () => {
      if (await this.hasSymlinkInPath(relPath)) {
        return "symlink_skipped";
      }
      const currentSha = await this.computeLocalSyncSha(relPath);
      if (currentSha === null) {
        return "deleted";
      }
      if (currentSha !== expectedLocalSha) {
        return "local_modified";
      }
      this.markEchoSuppressed(relPath, true, null);
      await this.fsPort.unlink(relPath);
      await this.pruneEmptyParentDirs(parentDir(relPath));
      return "deleted";
    });
  }

  private async applyPullWriteWithToctou(
    relPath: string,
    remoteBytes: Uint8Array,
    remote: RemoteFileSnapshot,
    toctou: { skipToctou: boolean; expectedPreSha: string | null },
    baseline: SyncBaseline,
    existingLowerPaths: Set<string>,
  ): Promise<{
    remoteWritten: boolean;
    skippedSymlink?: boolean;
    conflictCopy?: { conflict: PendingConflict; bytes: Uint8Array; sha256: string };
  }> {
    let conflictCopy: { conflict: PendingConflict; bytes: Uint8Array; sha256: string } | undefined;

    if (isProjectConfigPath(relPath)) {
      if (await this.hasSymlinkInPath(relPath)) {
        return { remoteWritten: false, skippedSymlink: true };
      }
      const hydrated = injectLocalProjectId(remoteBytes, this.reloadHooks.getLocalProjectId());
      if (!hydrated.ok) {
        const conflictPath = buildConflictPath(
          relPath,
          this.now(),
          baseline.deviceId,
          existingLowerPaths,
        );
        existingLowerPaths.add(conflictPath.toLowerCase());
        await this.writeFileLocked(conflictPath, remoteBytes);
        const sha = await sha256Hex(remoteBytes);
        const conflict: PendingConflict = {
          canonicalPath: relPath,
          conflictPath,
          detectedAt: this.now(),
        };
        baseline.pendingConflicts = [
          ...baseline.pendingConflicts.filter((c) => c.canonicalPath !== relPath),
          conflict,
        ];
        return {
          remoteWritten: false,
          conflictCopy: { conflict, bytes: remoteBytes, sha256: sha },
        };
      }
      if (!toctou.skipToctou) {
        const currentRaw = await this.mutex.run(relPath, () => this.readBytesOrNull(relPath));
        if (currentRaw !== null) {
          const curCanon = canonicalizeProjectYamlForSync(currentRaw);
          const curBytes = curCanon.ok ? curCanon.bytes : currentRaw;
          const curSha = await sha256Hex(curBytes);
          if (curSha !== toctou.expectedPreSha && curSha !== remote.sha256) {
            const conflictPath = buildConflictPath(
              relPath,
              this.now(),
              baseline.deviceId,
              existingLowerPaths,
            );
            existingLowerPaths.add(conflictPath.toLowerCase());
            await this.writeFileLocked(conflictPath, curBytes);
            const conflict: PendingConflict = {
              canonicalPath: relPath,
              conflictPath,
              detectedAt: this.now(),
            };
            baseline.pendingConflicts = [
              ...baseline.pendingConflicts.filter((c) => c.canonicalPath !== relPath),
              conflict,
            ];
            conflictCopy = { conflict, bytes: curBytes, sha256: curSha };
          }
        }
      }
      this.markEchoSuppressed(relPath, false, remote.sha256);
      if (this.reloadHooks.applySyncedProjectConfig) {
        await this.reloadHooks.applySyncedProjectConfig(hydrated.yaml);
      } else {
        await this.writeFileLocked(relPath, hydrated.bytes);
      }
      const sanitizedName = sanitizeCloudSpaceName(hydrated.name);
      if (sanitizedName) {
        baseline.cloudSpaceName = sanitizedName;
      }
      return { remoteWritten: true, conflictCopy };
    }

    let skippedSymlink = false;
    await this.mutex.run(relPath, async () => {
      if (await this.hasSymlinkInPath(relPath)) {
        skippedSymlink = true;
        return;
      }
      if (!toctou.skipToctou) {
        const currentBytes = await this.readBytesOrNull(relPath);
        if (currentBytes !== null) {
          const currentSha = await sha256Hex(currentBytes);
          if (currentSha !== toctou.expectedPreSha && currentSha !== remote.sha256) {
            const conflictPath = buildConflictPath(
              relPath,
              this.now(),
              baseline.deviceId,
              existingLowerPaths,
            );
            existingLowerPaths.add(conflictPath.toLowerCase());
            if (!(await this.hasSymlinkInPath(conflictPath))) {
              await this.writeFileUnlocked(conflictPath, currentBytes);
              const conflict: PendingConflict = {
                canonicalPath: relPath,
                conflictPath,
                detectedAt: this.now(),
              };
              baseline.pendingConflicts = [
                ...baseline.pendingConflicts.filter((c) => c.canonicalPath !== relPath),
                conflict,
              ];
              conflictCopy = { conflict, bytes: currentBytes, sha256: currentSha };
            }
          }
        }
      }
      this.markEchoSuppressed(relPath, false, remote.sha256);
      await this.writeFileUnlocked(relPath, remoteBytes);
    });

    if (skippedSymlink) {
      return { remoteWritten: false, skippedSymlink: true };
    }
    return { remoteWritten: true, conflictCopy };
  }

  private async applyConflict(
    relPath: string,
    remoteBytes: Uint8Array,
    remote: RemoteFileSnapshot,
    baseline: SyncBaseline,
    existingLowerPaths: Set<string>,
  ): Promise<
    | { kind: "symlink_skipped"; conflictCopy?: undefined }
    | {
        kind: "remote_invalid_kept_local";
        conflictCopy: { conflict: PendingConflict; bytes: Uint8Array; sha256: string };
      }
    | {
        kind: "merged";
        mergedBytes: Uint8Array;
        mergedSha: string;
        conflictCopy?: undefined;
      }
    | {
        kind: "pulled";
        conflictCopy?: { conflict: PendingConflict; bytes: Uint8Array; sha256: string };
      }
  > {
    if (isProjectConfigPath(relPath)) {
      if (await this.hasSymlinkInPath(relPath)) {
        return { kind: "symlink_skipped" };
      }
      const hydrated = injectLocalProjectId(remoteBytes, this.reloadHooks.getLocalProjectId());
      if (!hydrated.ok) {
        const conflictPath = buildConflictPath(
          relPath,
          this.now(),
          baseline.deviceId,
          existingLowerPaths,
        );
        existingLowerPaths.add(conflictPath.toLowerCase());
        await this.writeFileLocked(conflictPath, remoteBytes);
        const sha = await sha256Hex(remoteBytes);
        const conflict: PendingConflict = {
          canonicalPath: relPath,
          conflictPath,
          detectedAt: this.now(),
        };
        baseline.pendingConflicts = [
          ...baseline.pendingConflicts.filter((c) => c.canonicalPath !== relPath),
          conflict,
        ];
        return {
          kind: "remote_invalid_kept_local",
          conflictCopy: { conflict, bytes: remoteBytes, sha256: sha },
        };
      }

      const localRaw = await this.mutex.run(relPath, () => this.readBytesOrNull(relPath));
      let conflictCopy: { conflict: PendingConflict; bytes: Uint8Array; sha256: string } | undefined;
      if (localRaw !== null) {
        const localCanon = canonicalizeProjectYamlForSync(localRaw);
        const copyBytes = localCanon.ok ? localCanon.bytes : localRaw;
        const copySha = await sha256Hex(copyBytes);
        if (copySha !== remote.sha256) {
          const conflictPath = buildConflictPath(
            relPath,
            this.now(),
            baseline.deviceId,
            existingLowerPaths,
          );
          existingLowerPaths.add(conflictPath.toLowerCase());
          await this.writeFileLocked(conflictPath, copyBytes);
          const conflict: PendingConflict = {
            canonicalPath: relPath,
            conflictPath,
            detectedAt: this.now(),
          };
          baseline.pendingConflicts = [
            ...baseline.pendingConflicts.filter((c) => c.canonicalPath !== relPath),
            conflict,
          ];
          conflictCopy = { conflict, bytes: copyBytes, sha256: copySha };
        }
      }

      this.markEchoSuppressed(relPath, false, remote.sha256);
      if (this.reloadHooks.applySyncedProjectConfig) {
        await this.reloadHooks.applySyncedProjectConfig(hydrated.yaml);
      } else {
        await this.writeFileLocked(relPath, hydrated.bytes);
      }
      const sanitizedName = sanitizeCloudSpaceName(hydrated.name);
      if (sanitizedName) {
        baseline.cloudSpaceName = sanitizedName;
      }
      return { kind: "pulled", conflictCopy };
    }

    return this.mutex.run(relPath, async () => {
      if (await this.hasSymlinkInPath(relPath)) {
        return { kind: "symlink_skipped" as const };
      }
      const localBytes = await this.readBytesOrNull(relPath);
      if (localBytes === null) {
        this.markEchoSuppressed(relPath, false, remote.sha256);
        await this.writeFileUnlocked(relPath, remoteBytes);
        return { kind: "pulled" as const };
      }

      const localSha = await sha256Hex(localBytes);
      if (localSha === remote.sha256) {
        return { kind: "pulled" as const };
      }

      const merger = this.mergers.find(relPath);
      if (merger) {
        const merged = merger.merge({
          relPath,
          base: null,
          local: localBytes,
          remote: remoteBytes,
        });
        if (merged.kind === "merged") {
          const mergedSha = await sha256Hex(merged.bytes);
          this.markEchoSuppressed(relPath, false, mergedSha);
          await this.writeFileUnlocked(relPath, merged.bytes);
          return {
            kind: "merged" as const,
            mergedBytes: merged.bytes,
            mergedSha,
          };
        }
      }

      const conflictPath = buildConflictPath(
        relPath,
        this.now(),
        baseline.deviceId,
        existingLowerPaths,
      );
      existingLowerPaths.add(conflictPath.toLowerCase());
      await this.writeFileUnlocked(conflictPath, localBytes);
      this.markEchoSuppressed(relPath, false, remote.sha256);
      await this.writeFileUnlocked(relPath, remoteBytes);

      const conflict: PendingConflict = {
        canonicalPath: relPath,
        conflictPath,
        detectedAt: this.now(),
      };
      baseline.pendingConflicts = [
        ...baseline.pendingConflicts.filter((c) => c.canonicalPath !== relPath),
        conflict,
      ];
      return {
        kind: "pulled" as const,
        conflictCopy: { conflict, bytes: localBytes, sha256: localSha },
      };
    });
  }

  private async hasSymlinkInPath(relPath: string): Promise<boolean> {
    const segments = relPath.split("/").filter(Boolean);
    for (let i = 0; i < segments.length; i += 1) {
      const dir = i === 0 ? "" : segments.slice(0, i).join("/");
      let entries;
      try {
        entries = await this.fsPort.readdir(dir);
      } catch (err) {
        if (isMissingFileError(err)) return false;
        throw err;
      }
      const seg = segments[i];
      const match = entries.find((entry) => entry.name === seg);
      if (match?.isSymbolicLink) {
        return true;
      }
      if (!match) {
        return false;
      }
    }
    return false;
  }

  private async pruneEmptyParentDirs(startDir: string): Promise<void> {
    let dir = startDir;
    while (dir && dir !== ".spherse") {
      let entries;
      try {
        entries = await this.fsPort.readdir(dir);
      } catch (err) {
        if (isMissingFileError(err)) break;
        return;
      }
      if (entries.length > 0) break;
      try {
        await this.fsPort.rm(dir, { recursive: true });
      } catch {
        break;
      }
      dir = parentDir(dir);
    }
  }

  private async waitForActiveCycle(): Promise<void> {
    if (this.activeCycle) {
      await this.activeCycle.catch(() => undefined);
    }
  }

  private async writeFileLocked(relPath: string, bytes: Uint8Array): Promise<void> {
    await this.mutex.run(relPath, () => this.writeFileUnlocked(relPath, bytes));
  }

  private async deleteFileLocked(relPath: string): Promise<void> {
    await this.mutex.run(relPath, async () => {
      try {
        await this.fsPort.unlink(relPath);
        await this.pruneEmptyParentDirs(parentDir(relPath));
      } catch (err) {
        if (!isMissingFileError(err)) throw err;
      }
    });
  }

  private async writeFileUnlocked(relPath: string, bytes: Uint8Array): Promise<void> {
    const existing = await this.fsPort.stat(relPath);
    if (existing?.isDirectory) {
      const children = await this.fsPort.readdir(relPath);
      if (children.length === 0) {
        await this.fsPort.rm(relPath, { recursive: true });
      }
    }
    const dir = parentDir(relPath);
    if (dir) {
      await this.fsPort.mkdirp(dir);
    }
    if (this.fsPort.capabilities.atomicRename) {
      const tmpPath = `${relPath}.spsync.tmp`;
      await this.fsPort.writeBinaryFile(tmpPath, bytes);
      await this.fsPort.rename(tmpPath, relPath);
      return;
    }
    await this.fsPort.writeBinaryFile(relPath, bytes);
  }

  private async uploadAndCommitBatches(
    baseline: SyncBaseline,
    pushMap: Map<string, { bytes: Uint8Array; sha256: string }>,
    deletePaths: string[],
    aggregate: SyncCycleResult,
    signal: AbortSignal,
  ): Promise<void> {
    const allOps: Array<{
      op: CloudCommitOp;
      bytes?: Uint8Array;
      sha256?: string;
    }> = [];

    for (const delPath of [...deletePaths].sort()) {
      allOps.push({ op: { op: "delete", path: delPath } });
    }
    for (const [path, entry] of [...pushMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      allOps.push({
        op: {
          op: "upsert",
          path,
          sha256: entry.sha256,
          sizeBytes: entry.bytes.byteLength,
        },
        bytes: entry.bytes,
        sha256: entry.sha256,
      });
    }

    const batches: Array<typeof allOps> = [];
    let current: typeof allOps = [];
    let currentUniqueBlobs = new Set<string>();

    for (const item of allOps) {
      const needsBlob =
        item.op.op === "upsert" &&
        item.op.sizeBytes > 0 &&
        item.sha256 !== EMPTY_FILE_SHA256 &&
        item.sha256 !== undefined;
      const wouldExceedOps = current.length >= MAX_COMMIT_OPS;
      const wouldExceedBlobs =
        needsBlob &&
        item.sha256 !== undefined &&
        !currentUniqueBlobs.has(item.sha256) &&
        currentUniqueBlobs.size >= MAX_COMMIT_PENDING_BLOBS;

      if (wouldExceedOps || wouldExceedBlobs) {
        batches.push(current);
        current = [];
        currentUniqueBlobs = new Set<string>();
      }
      current.push(item);
      if (needsBlob && item.sha256) {
        currentUniqueBlobs.add(item.sha256);
      }
    }
    if (current.length > 0) {
      batches.push(current);
    }

    for (const batch of batches) {
      const uniqueBlobs = new Map<string, Uint8Array>();
      for (const item of batch) {
        if (item.op.op === "upsert" && item.op.sizeBytes > 0 && item.bytes && item.sha256) {
          uniqueBlobs.set(item.sha256, item.bytes);
        }
      }

      if (uniqueBlobs.size > 0) {
        const items: CloudPresignUploadItem[] = [...uniqueBlobs.entries()].map(([sha256, b]) => ({
          sha256,
          sizeBytes: b.byteLength,
        }));
        for (let i = 0; i < items.length; i += MAX_PRESIGN_BATCH_SIZE) {
          const chunk = items.slice(i, i + MAX_PRESIGN_BATCH_SIZE);
          const presigned = await this.cloud.presignUpload(baseline.cloudSpaceId, chunk, signal);
          const uploads = presigned.results.filter(
            (r): r is Extract<typeof r, { status: "upload" }> => r.status === "upload",
          );
          await runWithConcurrency(uploads, this.transferConcurrency, async (target) => {
            const bytes = uniqueBlobs.get(target.sha256);
            if (!bytes) return;
            await this.cloud.uploadBlob(target.uploadUrl, target.headers, bytes, signal);
          });
        }
      }

      const projectConfigItem = batch.find(
        (item) => item.op.op === "upsert" && isProjectConfigPath(item.op.path),
      );
      let spaceName: string | undefined;
      if (projectConfigItem?.bytes) {
        const parsed = canonicalizeProjectYamlForSync(projectConfigItem.bytes);
        const candidateName = parsed.ok ? sanitizeCloudSpaceName(parsed.name) : undefined;
        if (candidateName && candidateName !== baseline.cloudSpaceName) {
          spaceName = candidateName;
        }
      }

      const commitRes = await this.cloud.commit(
        baseline.cloudSpaceId,
        {
          baseRevision: baseline.lastSyncedRevision,
          idempotencyKey: randomId(),
          deviceId: baseline.deviceId,
          ...(spaceName ? { spaceName } : {}),
          ops: batch.map((item) => item.op),
        },
        signal,
      );

      baseline.lastSyncedRevision = commitRes.headRevision;
      if (spaceName) {
        baseline.cloudSpaceName = spaceName;
      }

      for (const item of batch) {
        if (item.op.op === "delete") {
          delete baseline.files[item.op.path];
          aggregate.deletedRemote.push(item.op.path);
        } else {
          const st = await this.fsPort.stat(item.op.path);
          baseline.files[item.op.path] = {
            sha256: item.op.sha256,
            size: item.op.sizeBytes,
            revision: commitRes.revision,
            localMtime: st?.mtime,
            localSize: st?.size,
          };
          aggregate.pushed.push(item.op.path);
        }
      }
      await this.persistBaseline(baseline);
    }
  }

  private async triggerReloadHooks(paths: readonly string[]): Promise<void> {
    let agentsDirty = false;
    const memorySlugs = new Set<string>();

    for (const p of paths) {
      if (isAgentProfilePath(p)) {
        agentsDirty = true;
      }
      const slug = extractAgentSlugFromMemoryPath(p);
      if (slug) {
        memorySlugs.add(slug);
      }
    }

    if (agentsDirty && this.reloadHooks.reconcileAgents) {
      await this.reloadHooks.reconcileAgents();
    }
    if (this.reloadHooks.reloadAgentMemory) {
      for (const slug of memorySlugs) {
        await this.reloadHooks.reloadAgentMemory(slug);
      }
    }
    if (this.reloadHooks.onPulledPaths) {
      await this.reloadHooks.onPulledPaths(paths);
    }
  }

  private markEchoSuppressed(relPath: string, deleted: boolean, sha256: string | null): void {
    this.recentlyPulled.set(relPath, {
      deleted,
      sha256,
      expiresAt: this.now() + this.echoTtlMs,
    });
  }

  private async persistBaseline(baseline: SyncBaseline): Promise<void> {
    baseline.generation += 1;
    this.baseline = baseline;
    await this.stateStore.save(baseline);
  }

  private emitStatus(): void {
    this.onStatusChange?.(this.getStatus());
  }
}
