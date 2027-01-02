import { isMissingFileError, type FsPort } from "@spherse/storage";
import type { SyncBaseline, SyncStateStore } from "@spherse/sync";
import { getWorkerOpfsRootPort, storageScope, trackOpfsWrite } from "./opfs-json.js";

const SYNC_STATE_DIR_NAME = "spherse-sync";

export interface OpfsSyncStateStoreOptions {
  readonly getRootPort?: () => Promise<FsPort>;
  readonly scope?: string;
}

function assertValidDirName(dirName: string): void {
  if (
    typeof dirName !== "string" ||
    dirName.length === 0 ||
    dirName === "." ||
    dirName === ".." ||
    /[/\\]/.test(dirName)
  ) {
    throw new Error(`Invalid sync state dirName: ${String(dirName)}`);
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidBaseline(value: unknown): value is SyncBaseline {
  if (!isPlainRecord(value)) return false;
  const v = value as Partial<SyncBaseline>;
  return (
    v.version === 1 &&
    typeof v.generation === "number" &&
    Number.isInteger(v.generation) &&
    v.generation >= 1 &&
    typeof v.cloudSpaceId === "string" &&
    v.cloudSpaceId.length > 0 &&
    typeof v.cloudSpaceName === "string" &&
    v.cloudSpaceName.length > 0 &&
    typeof v.deviceId === "string" &&
    v.deviceId.length > 0 &&
    (v.role === "owner" || v.role === "editor" || v.role === "viewer") &&
    typeof v.lastSyncedRevision === "number" &&
    Number.isInteger(v.lastSyncedRevision) &&
    v.lastSyncedRevision >= 0 &&
    isPlainRecord(v.files) &&
    isPlainRecord(v.inProgressPulls) &&
    Array.isArray(v.pendingConflicts) &&
    Array.isArray(v.skippedOversized)
  );
}

function syncDirPath(scope: string): string {
  return `${scope}${SYNC_STATE_DIR_NAME}`;
}

function slotPath(scope: string, dirName: string, slot: "a" | "b"): string {
  return `${syncDirPath(scope)}/${dirName}.${slot}.json`;
}

async function readSlot(port: FsPort, path: string): Promise<SyncBaseline | null> {
  let raw: string;
  try {
    raw = await port.readFile(path);
  } catch (err) {
    if (isMissingFileError(err)) return null;
    const name = (err as { name?: unknown } | null)?.name;
    if (name === "TypeMismatchError") return null;
    throw err;
  }
  if (!raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isValidBaseline(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function deleteOpfsSyncState(
  dirName: string,
  options: OpfsSyncStateStoreOptions = {},
): Promise<void> {
  assertValidDirName(dirName);
  const scope = options.scope ?? storageScope();
  const getRootPort = options.getRootPort ?? getWorkerOpfsRootPort;
  const port = await getRootPort();
  for (const slot of ["a", "b"] as const) {
    try {
      await port.unlink(slotPath(scope, dirName, slot));
    } catch (err) {
      if (!isMissingFileError(err)) throw err;
    }
  }
}

export class OpfsSyncStateStore implements SyncStateStore {
  private readonly dirName: string;
  private readonly scope: string;
  private readonly getRootPort: () => Promise<FsPort>;
  private activeSlot: "a" | "b" | null = null;
  private lastGeneration = 0;
  private dirEnsured = false;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(dirName: string, options: OpfsSyncStateStoreOptions = {}) {
    assertValidDirName(dirName);
    this.dirName = dirName;
    this.scope = options.scope ?? storageScope();
    this.getRootPort = options.getRootPort ?? getWorkerOpfsRootPort;
  }

  private enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(fn, fn);
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return trackOpfsWrite(run);
  }

  async load(): Promise<SyncBaseline | null> {
    await this.writeChain;
    const port = await this.getRootPort();
    const [a, b] = await Promise.all([
      readSlot(port, slotPath(this.scope, this.dirName, "a")),
      readSlot(port, slotPath(this.scope, this.dirName, "b")),
    ]);

    if (a && b) {
      if (b.generation > a.generation) {
        this.activeSlot = "b";
        this.lastGeneration = b.generation;
        return b;
      }
      this.activeSlot = "a";
      this.lastGeneration = a.generation;
      return a;
    }
    if (a) {
      this.activeSlot = "a";
      this.lastGeneration = a.generation;
      return a;
    }
    if (b) {
      this.activeSlot = "b";
      this.lastGeneration = b.generation;
      return b;
    }
    this.activeSlot = null;
    this.lastGeneration = 0;
    return null;
  }

  async save(baseline: SyncBaseline): Promise<void> {
    const snapshot: SyncBaseline = structuredClone(baseline);
    await this.enqueueWrite(async () => {
      const nextGeneration = Math.max(snapshot.generation, this.lastGeneration + 1);
      snapshot.generation = nextGeneration;
      const nextSlot: "a" | "b" = this.activeSlot === "a" ? "b" : "a";
      const path = slotPath(this.scope, this.dirName, nextSlot);
      const port = await this.getRootPort();
      if (!this.dirEnsured) {
        await port.mkdirp(syncDirPath(this.scope));
        this.dirEnsured = true;
      }
      await port.writeFile(path, JSON.stringify(snapshot));
      this.activeSlot = nextSlot;
      this.lastGeneration = nextGeneration;
    });
  }

  async clear(): Promise<void> {
    await this.enqueueWrite(async () => {
      await deleteOpfsSyncState(this.dirName, {
        scope: this.scope,
        getRootPort: this.getRootPort,
      });
      this.activeSlot = null;
      this.lastGeneration = 0;
    });
  }
}
