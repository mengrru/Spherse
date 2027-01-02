import type { CloudSpaceRole, CloudSyncQuota } from "@spherse/contracts";

export const EMPTY_FILE_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export const DEFAULT_MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_PRESIGN_BATCH_SIZE = 50;
export const MAX_COMMIT_OPS = 200;
export const MAX_COMMIT_PENDING_BLOBS = 50;

export interface PathMutex {
  run<T>(key: string, fn: () => Promise<T>): Promise<T>;
}

export interface SyncBaselineFile {
  sha256: string;
  size: number;
  revision: number;
  localMtime?: number;
  localSize?: number;
}

export interface PendingConflict {
  canonicalPath: string;
  conflictPath: string;
  detectedAt: number;
}

export interface SkippedOversizedFile {
  path: string;
  sizeBytes: number;
}

export interface SyncBaseline {
  version: 1;
  generation: number;
  cloudSpaceId: string;
  cloudSpaceName: string;
  deviceId: string;
  role: CloudSpaceRole;
  lastSyncedRevision: number;
  files: Record<string, SyncBaselineFile>;
  inProgressPulls: Record<string, string>;
  pendingConflicts: PendingConflict[];
  skippedOversized: SkippedOversizedFile[];
  lastSyncedAt?: number;
}

export interface SyncStateStore {
  load(): Promise<SyncBaseline | null>;
  save(baseline: SyncBaseline): Promise<void>;
  clear(): Promise<void>;
}

export type SyncPhase =
  | "unbound"
  | "idle"
  | "syncing"
  | "paused_deleted"
  | "paused_forbidden"
  | "error";

export interface SyncStatusSnapshot {
  phase: SyncPhase;
  cloudSpaceId: string | null;
  cloudSpaceName: string | null;
  role: CloudSpaceRole | null;
  lastSyncedRevision: number;
  lastSyncedAt: number | null;
  pendingConflicts: PendingConflict[];
  skippedOversized: SkippedOversizedFile[];
  quota: CloudSyncQuota | null;
  lastError: { code: string; message: string } | null;
}

export type FileMergeResult =
  | { kind: "merged"; bytes: Uint8Array }
  | { kind: "conflict" };

export interface FileMerger {
  readonly name: string;
  matches(relPath: string): boolean;
  merge(input: {
    relPath: string;
    base: Uint8Array | null;
    local: Uint8Array;
    remote: Uint8Array;
  }): FileMergeResult;
}

export interface SyncReloadHooks {
  getLocalProjectId(): string;
  getProjectName(): string;
  applySyncedProjectConfig?(canonicalYaml: string): Promise<void>;
  reconcileAgents?(): Promise<void>;
  reloadAgentMemory?(agentSlug: string): Promise<void>;
  onPulledPaths?(paths: readonly string[]): Promise<void> | void;
}

export interface SyncCycleResult {
  pulled: string[];
  pushed: string[];
  deletedLocal: string[];
  deletedRemote: string[];
  conflicts: PendingConflict[];
  merged: string[];
  headRevision: number;
  skippedOversized: SkippedOversizedFile[];
}

export type ConflictResolutionChoice = "keep-remote" | "keep-local";
