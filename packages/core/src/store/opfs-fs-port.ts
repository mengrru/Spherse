import { ConflictError } from "../errors.js";
import type { FsAppendOptions, FsEntry, FsPort, FsStat, FsWatchEvent, FsWatchEventKind } from "./fs-port.js";

const DRIVE_RE = /^[a-zA-Z]:/;
const textEncoder = new TextEncoder();
const DEFAULT_OPFS_OP_TIMEOUT_MS = 15_000;
const DEFAULT_LOCK_RETRY_DELAYS_MS: readonly number[] = [20, 40, 80, 160, 320];

export interface OpfsFsPortOptions {
  readonly opTimeoutMs?: number;
  readonly lockRetryDelaysMs?: readonly number[];
}

interface OpfsSyncAccessHandle {
  getSize(): number;
  truncate(newSize: number): void;
  write(buffer: BufferSource, options?: { at?: number }): number;
  flush(): void;
  close(): void;
}

type SyncCapableFileHandle = FileSystemFileHandle & {
  createSyncAccessHandle?: () => Promise<OpfsSyncAccessHandle>;
  createWritable?: FileSystemFileHandle["createWritable"];
};

function isOpfsLockError(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === "NoModificationAllowedError";
}

function isTransientOpfsReadError(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  return name === "NoModificationAllowedError" || name === "NotReadableError";
}

function isInvalidHandleError(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  return name === "InvalidStateError" || name === "UnknownError";
}

function createOpTimeoutError(timeoutMs: number): Error {
  const err = new Error(`OPFS operation timed out after ${timeoutMs}ms`);
  err.name = "TimeoutError";
  return err;
}

function assertNotAborted(signal: AbortSignal, timeoutMs: number): void {
  if (signal.aborted) {
    throw createOpTimeoutError(timeoutMs);
  }
}

function sleepAbortable(ms: number, signal: AbortSignal, timeoutMs: number): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(createOpTimeoutError(timeoutMs));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(createOpTimeoutError(timeoutMs));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function retryTransientOpfs<T>(
  fn: () => Promise<T>,
  delaysMs: readonly number[],
  shouldRetry: (err: unknown) => boolean,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<T> {
  let attempt = 0;
  for (;;) {
    assertNotAborted(signal, timeoutMs);
    try {
      return await fn();
    } catch (err) {
      if (signal.aborted) {
        throw createOpTimeoutError(timeoutMs);
      }
      if (!shouldRetry(err) || attempt >= delaysMs.length) {
        throw err;
      }
      const delay = delaysMs[attempt++];
      await sleepAbortable(delay, signal, timeoutMs);
    }
  }
}

function writeAllBytes(access: OpfsSyncAccessHandle, bytes: Uint8Array<ArrayBuffer>, startOffset: number): void {
  let written = 0;
  while (written < bytes.byteLength) {
    const view = written === 0 ? bytes : bytes.subarray(written);
    const count = access.write(view, { at: startOffset + written });
    if (count <= 0) {
      throw new Error("OPFS sync write made no progress");
    }
    written += count;
  }
}

function toOwnedUint8Array(data: Uint8Array): Uint8Array<ArrayBuffer> {
  return data.buffer instanceof ArrayBuffer && data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
    ? (data as Uint8Array<ArrayBuffer>)
    : new Uint8Array(data);
}

interface OpfsWatcher {
  readonly prefix: string;
  readonly onChange: (event: FsWatchEvent) => void;
}

function assertRelInside(rel: string): string[] {
  const normalized = rel.replace(/\\/g, "/");
  if (normalized.startsWith("/") || DRIVE_RE.test(normalized)) {
    throw new Error(`FsPort rejects absolute path: ${rel}`);
  }
  const segments: string[] = [];
  for (const part of normalized.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (segments.length === 0) throw new Error(`FsPort rejects escaping path: ${rel}`);
      segments.pop();
      continue;
    }
    segments.push(part);
  }
  return segments;
}

function dirnameSegments(segments: string[]): string[] {
  return segments.slice(0, -1);
}

export class OpfsFsPort implements FsPort {
  readonly capabilities = { atomicRename: false, watch: true };
  private root: FileSystemDirectoryHandle | null;
  private readonly rootName: string;
  private readonly opTimeoutMs: number;
  private readonly lockRetryDelaysMs: readonly number[];
  private readonly watchers = new Set<OpfsWatcher>();
  private opChain: Promise<void> = Promise.resolve();

  private constructor(
    root: FileSystemDirectoryHandle,
    rootName: string,
    options: OpfsFsPortOptions = {},
  ) {
    this.root = root;
    this.rootName = rootName;
    const rawTimeout = options.opTimeoutMs ?? DEFAULT_OPFS_OP_TIMEOUT_MS;
    this.opTimeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 0;
    this.lockRetryDelaysMs = options.lockRetryDelaysMs ?? DEFAULT_LOCK_RETRY_DELAYS_MS;
  }

  private enqueueOp<T>(fn: (signal: AbortSignal, touch: () => void) => Promise<T>): Promise<T> {
    const prev = this.opChain;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.opChain = gate;
    return (async (): Promise<T> => {
      await prev;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | null = null;
      let onTimeout: (() => void) | null = null;
      const touch = (): void => {
        if (this.opTimeoutMs <= 0 || controller.signal.aborted || onTimeout === null) return;
        if (timer !== null) {
          clearTimeout(timer);
        }
        timer = setTimeout(onTimeout, this.opTimeoutMs);
      };
      let timeoutPromise: Promise<never> | null = null;
      if (this.opTimeoutMs > 0) {
        timeoutPromise = new Promise<never>((_resolve, reject) => {
          onTimeout = () => {
            timer = null;
            onTimeout = null;
            this.root = null;
            controller.abort();
            reject(createOpTimeoutError(this.opTimeoutMs));
          };
          timer = setTimeout(onTimeout, this.opTimeoutMs);
        });
      }
      const work = fn(controller.signal, touch);
      work.catch(() => {});
      try {
        if (timeoutPromise !== null) {
          return await Promise.race([work, timeoutPromise]);
        }
        return await work;
      } catch (err) {
        if (isInvalidHandleError(err)) {
          this.root = null;
        }
        throw err;
      } finally {
        onTimeout = null;
        if (timer !== null) {
          clearTimeout(timer);
        }
        release();
      }
    })();
  }

  private retryRead<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
    return retryTransientOpfs(fn, this.lockRetryDelaysMs, isTransientOpfsReadError, signal, this.opTimeoutMs);
  }

  private retryWrite<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
    return retryTransientOpfs(fn, this.lockRetryDelaysMs, isOpfsLockError, signal, this.opTimeoutMs);
  }

  private async getRoot(create: boolean, signal: AbortSignal): Promise<FileSystemDirectoryHandle> {
    assertNotAborted(signal, this.opTimeoutMs);
    if (this.root !== null) {
      return this.root;
    }
    const opfsRoot = await navigator.storage.getDirectory();
    let dir: FileSystemDirectoryHandle = opfsRoot;
    for (const part of this.rootName.split("/")) {
      if (part === "") continue;
      assertNotAborted(signal, this.opTimeoutMs);
      dir = await dir.getDirectoryHandle(part, { create });
    }
    if (!signal.aborted) {
      this.root = dir;
    }
    return dir;
  }

  static async open(rootDirName: string, options?: OpfsFsPortOptions): Promise<OpfsFsPort> {
    const opfsRoot = await navigator.storage.getDirectory();
    let root: FileSystemDirectoryHandle = opfsRoot;
    for (const part of rootDirName.split("/")) {
      if (part === "") continue;
      root = await root.getDirectoryHandle(part, { create: true });
    }
    return new OpfsFsPort(root, rootDirName, options);
  }

  async destroy(): Promise<void> {
    await this.enqueueOp(async (signal) => {
      this.watchers.clear();
      this.root = null;
      const segments = this.rootName.split("/").filter((part) => part !== "");
      if (segments.length === 0) return;
      assertNotAborted(signal, this.opTimeoutMs);
      const opfsRoot = await navigator.storage.getDirectory();
      let parent: FileSystemDirectoryHandle = opfsRoot;
      for (const part of segments.slice(0, -1)) {
        assertNotAborted(signal, this.opTimeoutMs);
        parent = await parent.getDirectoryHandle(part);
      }
      await this.retryWrite(async () => {
        assertNotAborted(signal, this.opTimeoutMs);
        await parent.removeEntry(segments[segments.length - 1], { recursive: true });
      }, signal);
    });
  }

  private emitWatch(relPath: string, kind: FsWatchEventKind, signal: AbortSignal): void {
    if (signal.aborted || relPath === "" || this.watchers.size === 0) return;
    const event: FsWatchEvent = { relPath, kind };
    for (const watcher of [...this.watchers]) {
      if (watcher.prefix !== "" && relPath !== watcher.prefix && !relPath.startsWith(`${watcher.prefix}/`)) {
        continue;
      }
      try {
        watcher.onChange(event);
      } catch {
        continue;
      }
    }
  }

  private emitCreatedDirs(created: readonly string[], signal: AbortSignal): void {
    if (signal.aborted) return;
    for (const rel of created) {
      this.emitWatch(rel, "add", signal);
    }
  }

  private async dirFor(
    segments: string[],
    create: boolean,
    signal: AbortSignal,
  ): Promise<FileSystemDirectoryHandle> {
    let dir = await this.getRoot(create, signal);
    for (const part of segments) {
      assertNotAborted(signal, this.opTimeoutMs);
      dir = await dir.getDirectoryHandle(part, { create });
    }
    return dir;
  }

  private async ensureDir(
    segments: string[],
    signal: AbortSignal,
  ): Promise<{ dir: FileSystemDirectoryHandle; created: string[] }> {
    if (this.watchers.size === 0) {
      return { dir: await this.dirFor(segments, true, signal), created: [] };
    }
    let dir = await this.getRoot(true, signal);
    const created: string[] = [];
    const acc: string[] = [];
    for (const part of segments) {
      assertNotAborted(signal, this.opTimeoutMs);
      acc.push(part);
      try {
        dir = await dir.getDirectoryHandle(part, { create: false });
      } catch (err) {
        if ((err as DOMException)?.name !== "NotFoundError") throw err;
        assertNotAborted(signal, this.opTimeoutMs);
        dir = await dir.getDirectoryHandle(part, { create: true });
        created.push(acc.join("/"));
      }
    }
    return { dir, created };
  }

  private async fileForRead(
    segments: string[],
    originalRel: string,
    signal: AbortSignal,
  ): Promise<FileSystemFileHandle> {
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${originalRel}`);
    const dir = await this.dirFor(dirnameSegments(segments), false, signal);
    assertNotAborted(signal, this.opTimeoutMs);
    return dir.getFileHandle(segments[segments.length - 1], { create: false });
  }

  private async fileForWrite(
    segments: string[],
    originalRel: string,
    signal: AbortSignal,
  ): Promise<{ handle: FileSystemFileHandle; created: string[] }> {
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${originalRel}`);
    const { dir, created } = await this.ensureDir(dirnameSegments(segments), signal);
    assertNotAborted(signal, this.opTimeoutMs);
    const handle = await dir.getFileHandle(segments[segments.length - 1], { create: true });
    assertNotAborted(signal, this.opTimeoutMs);
    return { handle, created };
  }

  private async statSegments(segments: string[], signal: AbortSignal): Promise<FsStat | null> {
    if (segments.length === 0) {
      return { isFile: false, isDirectory: true, size: 0, mtime: 0 };
    }
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await this.dirFor(dirnameSegments(segments), false, signal);
    } catch (err) {
      if ((err as DOMException)?.name === "NotFoundError") return null;
      throw err;
    }
    const name = segments[segments.length - 1];
    try {
      assertNotAborted(signal, this.opTimeoutMs);
      const file = await dir.getFileHandle(name);
      const blob = await this.retryRead(() => file.getFile(), signal);
      return { isFile: true, isDirectory: false, size: blob.size, mtime: blob.lastModified };
    } catch (err) {
      const name_ = (err as DOMException)?.name;
      if (name_ !== "NotFoundError" && name_ !== "TypeMismatchError") throw err;
    }
    try {
      assertNotAborted(signal, this.opTimeoutMs);
      await dir.getDirectoryHandle(name);
      return { isFile: false, isDirectory: true, size: 0, mtime: 0 };
    } catch (err) {
      const name_ = (err as DOMException)?.name;
      if (name_ !== "NotFoundError" && name_ !== "TypeMismatchError") throw err;
      return null;
    }
  }

  private async pathExists(segments: string[], signal: AbortSignal): Promise<boolean> {
    return (await this.statSegments(segments, signal)) !== null;
  }

  private async readdirSegments(segments: string[], signal: AbortSignal): Promise<FsEntry[]> {
    const dir =
      segments.length === 0
        ? await this.getRoot(false, signal)
        : await this.dirFor(segments, false, signal);
    return this.retryRead(async () => {
      const entries: FsEntry[] = [];
      for await (const handle of dir.values()) {
        assertNotAborted(signal, this.opTimeoutMs);
        entries.push({ name: handle.name, isDirectory: handle.kind === "directory" });
      }
      return entries;
    }, signal);
  }

  private async acquireSyncHandle(
    syncHandle: SyncCapableFileHandle,
    signal: AbortSignal,
  ): Promise<OpfsSyncAccessHandle> {
    const access = await this.retryWrite(() => syncHandle.createSyncAccessHandle!(), signal);
    if (signal.aborted) {
      try {
        access.close();
      } catch {
        void 0;
      }
      throw createOpTimeoutError(this.opTimeoutMs);
    }
    return access;
  }

  private async acquireWritable(
    syncHandle: SyncCapableFileHandle,
    signal: AbortSignal,
    options?: FileSystemCreateWritableOptions,
  ): Promise<FileSystemWritableFileStream> {
    const writable = await this.retryWrite(
      () => (options !== undefined ? syncHandle.createWritable!(options) : syncHandle.createWritable!()),
      signal,
    );
    if (signal.aborted) {
      await writable.abort().catch(() => {});
      throw createOpTimeoutError(this.opTimeoutMs);
    }
    return writable;
  }

  private async writeTextInternal(
    segments: string[],
    content: string,
    originalRel: string,
    signal: AbortSignal,
  ): Promise<string[]> {
    const { handle, created } = await this.fileForWrite(segments, originalRel, signal);
    const syncHandle = handle as SyncCapableFileHandle;
    if (typeof syncHandle.createWritable === "function") {
      const writable = await this.acquireWritable(syncHandle, signal);
      try {
        await writable.write(content);
        if (signal.aborted) {
          await writable.abort().catch(() => {});
          throw createOpTimeoutError(this.opTimeoutMs);
        }
        await writable.close();
      } catch (err) {
        await writable.abort().catch(() => {});
        throw err;
      }
      return created;
    }
    if (typeof syncHandle.createSyncAccessHandle === "function") {
      const access = await this.acquireSyncHandle(syncHandle, signal);
      try {
        assertNotAborted(signal, this.opTimeoutMs);
        const bytes = textEncoder.encode(content);
        access.truncate(0);
        if (bytes.byteLength > 0) {
          writeAllBytes(access, bytes, 0);
        }
        access.flush();
      } finally {
        access.close();
      }
      return created;
    }
    throw new Error(`OPFS handle supports neither createWritable nor createSyncAccessHandle: ${originalRel}`);
  }

  private async writeBinaryInternal(
    segments: string[],
    data: Uint8Array,
    originalRel: string,
    existed: boolean,
    signal: AbortSignal,
  ): Promise<string[]> {
    const { handle, created } = await this.fileForWrite(segments, originalRel, signal);
    const payload = toOwnedUint8Array(data);
    const syncHandle = handle as SyncCapableFileHandle;
    if (typeof syncHandle.createWritable === "function") {
      let writable: FileSystemWritableFileStream | undefined;
      try {
        writable = await this.acquireWritable(syncHandle, signal);
        await writable.write(payload);
        if (signal.aborted) {
          await writable.abort().catch(() => {});
          throw createOpTimeoutError(this.opTimeoutMs);
        }
        await writable.close();
      } catch (err) {
        await writable?.abort().catch(() => {});
        if (!existed && !signal.aborted) {
          await this.rmInternal(segments, { recursive: false }, signal).catch(() => {});
        }
        throw err;
      }
      return created;
    }
    if (typeof syncHandle.createSyncAccessHandle === "function") {
      let access: OpfsSyncAccessHandle | undefined;
      try {
        access = await this.acquireSyncHandle(syncHandle, signal);
        assertNotAborted(signal, this.opTimeoutMs);
        access.truncate(0);
        if (payload.byteLength > 0) {
          writeAllBytes(access, payload, 0);
        }
        access.flush();
        access.close();
        access = undefined;
      } catch (err) {
        if (access) {
          try {
            access.close();
          } catch {
            void 0;
          }
          access = undefined;
        }
        if (!existed && !signal.aborted) {
          await this.rmInternal(segments, { recursive: false }, signal).catch(() => {});
        }
        throw err;
      }
      return created;
    }
    if (!existed && !signal.aborted) {
      await this.rmInternal(segments, { recursive: false }, signal).catch(() => {});
    }
    throw new Error(`OPFS handle supports neither createWritable nor createSyncAccessHandle: ${originalRel}`);
  }

  private async rmInternal(
    segments: string[],
    options: { recursive: boolean },
    signal: AbortSignal,
  ): Promise<boolean> {
    if (segments.length === 0) return false;
    try {
      const dir = await this.dirFor(dirnameSegments(segments), false, signal);
      return await this.retryWrite(async () => {
        assertNotAborted(signal, this.opTimeoutMs);
        try {
          await dir.removeEntry(segments[segments.length - 1], { recursive: options.recursive });
          return true;
        } catch (err) {
          if ((err as DOMException)?.name === "NotFoundError") return false;
          throw err;
        }
      }, signal);
    } catch (err) {
      if ((err as DOMException)?.name !== "NotFoundError") throw err;
      return false;
    }
  }

  private async copyFileInternal(
    fromSegments: string[],
    toSegments: string[],
    originalFrom: string,
    originalTo: string,
    signal: AbortSignal,
  ): Promise<string[]> {
    const handle = await this.fileForRead(fromSegments, originalFrom, signal);
    const data = await this.retryRead(async () => {
      const file = await handle.getFile();
      return new Uint8Array(await file.arrayBuffer());
    }, signal);
    const existed = await this.pathExists(toSegments, signal);
    return this.writeBinaryInternal(toSegments, data, originalTo, existed, signal);
  }

  private async copyTreeInternal(
    fromSegments: string[],
    toSegments: string[],
    originalFrom: string,
    originalTo: string,
    signal: AbortSignal,
    touch: () => void,
    knownFromStat?: FsStat,
  ): Promise<void> {
    assertNotAborted(signal, this.opTimeoutMs);
    touch();
    const fromStat = knownFromStat ?? (await this.statSegments(fromSegments, signal));
    if (!fromStat) throw new Error(`FsPort copyTree source missing: ${originalFrom}`);
    if (fromStat.isFile) {
      await this.copyFileInternal(fromSegments, toSegments, originalFrom, originalTo, signal);
      touch();
      return;
    }
    const entries = await this.readdirSegments(fromSegments, signal);
    await this.dirFor(toSegments, true, signal);
    touch();
    for (const entry of entries) {
      assertNotAborted(signal, this.opTimeoutMs);
      await this.copyTreeInternal(
        [...fromSegments, entry.name],
        [...toSegments, entry.name],
        originalFrom,
        originalTo,
        signal,
        touch,
      );
    }
  }

  async readFile(relPath: string): Promise<string> {
    const segments = assertRelInside(relPath);
    return this.enqueueOp(async (signal) => {
      const handle = await this.fileForRead(segments, relPath, signal);
      return this.retryRead(async () => (await handle.getFile()).text(), signal);
    });
  }

  async readBinaryFile(relPath: string): Promise<Uint8Array> {
    const segments = assertRelInside(relPath);
    return this.enqueueOp(async (signal) => {
      const handle = await this.fileForRead(segments, relPath, signal);
      return this.retryRead(async () => {
        const file = await handle.getFile();
        return new Uint8Array(await file.arrayBuffer());
      }, signal);
    });
  }

  async writeFile(relPath: string, content: string): Promise<void> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${relPath}`);
    const key = segments.join("/");
    await this.enqueueOp(async (signal) => {
      const existed = this.watchers.size > 0 ? await this.pathExists(segments, signal) : false;
      const created = await this.writeTextInternal(segments, content, relPath, signal);
      this.emitCreatedDirs(created, signal);
      this.emitWatch(key, existed ? "change" : "add", signal);
    });
  }

  async writeBinaryFile(relPath: string, data: Uint8Array): Promise<void> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${relPath}`);
    const key = segments.join("/");
    await this.enqueueOp(async (signal) => {
      const existed = await this.pathExists(segments, signal);
      const created = await this.writeBinaryInternal(segments, data, relPath, existed, signal);
      this.emitCreatedDirs(created, signal);
      this.emitWatch(key, existed ? "change" : "add", signal);
    });
  }

  async writeFileIfMissing(relPath: string, content: string): Promise<boolean> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${relPath}`);
    const key = segments.join("/");
    return this.enqueueOp(async (signal) => {
      try {
        await this.fileForRead(segments, relPath, signal);
        return false;
      } catch (err) {
        if ((err as DOMException)?.name !== "NotFoundError") throw err;
      }
      const { handle, created } = await this.fileForWrite(segments, relPath, signal);
      const syncHandle = handle as SyncCapableFileHandle;
      if (content.length > 0 && typeof syncHandle.createSyncAccessHandle === "function") {
        const bytes = textEncoder.encode(content);
        let access: OpfsSyncAccessHandle;
        try {
          access = await this.acquireSyncHandle(syncHandle, signal);
        } catch (err) {
          if (!signal.aborted && isOpfsLockError(err)) {
            return false;
          }
          throw err;
        }
        let wrote = false;
        let failedAfterWrite = false;
        try {
          assertNotAborted(signal, this.opTimeoutMs);
          if (access.getSize() > 0) {
            return false;
          }
          wrote = true;
          writeAllBytes(access, bytes, 0);
          access.flush();
        } catch (err) {
          if (wrote) {
            failedAfterWrite = true;
            try {
              access.truncate(0);
              access.flush();
            } catch {
              void 0;
            }
          }
          throw err;
        } finally {
          access.close();
          if (failedAfterWrite && !signal.aborted) {
            await this.rmInternal(segments, { recursive: false }, signal).catch(() => {});
          }
        }
        this.emitCreatedDirs(created, signal);
        this.emitWatch(key, "add", signal);
        return true;
      }
      if (typeof syncHandle.createWritable === "function") {
        let writable: FileSystemWritableFileStream | undefined;
        try {
          writable = await this.acquireWritable(syncHandle, signal);
          await writable.write(content);
          if (signal.aborted) {
            await writable.abort().catch(() => {});
            throw createOpTimeoutError(this.opTimeoutMs);
          }
          await writable.close();
        } catch (err) {
          await writable?.abort().catch(() => {});
          if (!signal.aborted && isOpfsLockError(err)) {
            return false;
          }
          if (!signal.aborted) {
            await this.rmInternal(segments, { recursive: false }, signal).catch(() => {});
          }
          throw err;
        }
      } else if (typeof syncHandle.createSyncAccessHandle === "function") {
        let access: OpfsSyncAccessHandle;
        try {
          access = await this.acquireSyncHandle(syncHandle, signal);
        } catch (err) {
          if (!signal.aborted && isOpfsLockError(err)) {
            return false;
          }
          throw err;
        }
        try {
          assertNotAborted(signal, this.opTimeoutMs);
          access.truncate(0);
          access.flush();
        } finally {
          access.close();
        }
      } else {
        throw new Error(`OPFS handle supports neither createWritable nor createSyncAccessHandle: ${relPath}`);
      }
      this.emitCreatedDirs(created, signal);
      this.emitWatch(key, "add", signal);
      return true;
    });
  }

  async appendFile(relPath: string, content: string, options?: FsAppendOptions): Promise<void> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${relPath}`);
    const key = segments.join("/");
    const expectedSize = options?.expectedSize;
    await this.enqueueOp(async (signal) => {
      const existed = this.watchers.size > 0 ? await this.pathExists(segments, signal) : false;
      let handle: FileSystemFileHandle;
      let created: string[] = [];
      if (expectedSize !== undefined && expectedSize > 0) {
        try {
          handle = await this.fileForRead(segments, relPath, signal);
        } catch (err) {
          if ((err as DOMException)?.name === "NotFoundError") {
            throw new ConflictError(
              `Concurrent append conflict on ${relPath}: expected size ${expectedSize}, got 0`,
            );
          }
          throw err;
        }
      } else {
        const opened = await this.fileForWrite(segments, relPath, signal);
        handle = opened.handle;
        created = opened.created;
      }
      const syncHandle = handle as SyncCapableFileHandle;
      if (typeof syncHandle.createSyncAccessHandle === "function") {
        const bytes = textEncoder.encode(content);
        if (bytes.byteLength > 0 || expectedSize !== undefined) {
          let access: OpfsSyncAccessHandle;
          try {
            access = await this.acquireSyncHandle(syncHandle, signal);
          } catch (err) {
            if (!signal.aborted && expectedSize !== undefined && isOpfsLockError(err)) {
              throw new ConflictError(`Concurrent append lock conflict on ${relPath}`);
            }
            throw err;
          }
          let rollbackSize: number | null = null;
          try {
            assertNotAborted(signal, this.opTimeoutMs);
            const origSize = access.getSize();
            if (expectedSize !== undefined && origSize !== expectedSize) {
              throw new ConflictError(
                `Concurrent append conflict on ${relPath}: expected size ${expectedSize}, got ${origSize}`,
              );
            }
            if (bytes.byteLength > 0) {
              rollbackSize = origSize;
              writeAllBytes(access, bytes, origSize);
              access.flush();
            }
          } catch (err) {
            if (rollbackSize !== null) {
              try {
                access.truncate(rollbackSize);
                access.flush();
              } catch {
                void 0;
              }
            }
            throw err;
          } finally {
            access.close();
          }
        }
        this.emitCreatedDirs(created, signal);
        this.emitWatch(key, existed ? "change" : "add", signal);
        return;
      }
      let size = 0;
      try {
        size = (await this.retryRead(() => handle.getFile(), signal)).size;
      } catch (err) {
        if ((err as DOMException)?.name !== "NotFoundError") throw err;
      }
      if (expectedSize !== undefined && size !== expectedSize) {
        throw new ConflictError(
          `Concurrent append conflict on ${relPath}: expected size ${expectedSize}, got ${size}`,
        );
      }
      if (content.length === 0) {
        this.emitCreatedDirs(created, signal);
        this.emitWatch(key, existed ? "change" : "add", signal);
        return;
      }
      let writable: FileSystemWritableFileStream;
      try {
        writable = await this.acquireWritable(syncHandle, signal, { keepExistingData: true });
      } catch (err) {
        if (!signal.aborted && expectedSize !== undefined && isOpfsLockError(err)) {
          throw new ConflictError(`Concurrent append lock conflict on ${relPath}`);
        }
        throw err;
      }
      try {
        await writable.write({ type: "write", position: size, data: content });
        if (signal.aborted) {
          await writable.abort().catch(() => {});
          throw createOpTimeoutError(this.opTimeoutMs);
        }
        await writable.close();
      } catch (err) {
        await writable.abort().catch(() => {});
        throw err;
      }
      this.emitCreatedDirs(created, signal);
      this.emitWatch(key, existed ? "change" : "add", signal);
    });
  }

  async mkdirp(relPath: string): Promise<void> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) return;
    await this.enqueueOp(async (signal) => {
      const { created } = await this.ensureDir(segments, signal);
      this.emitCreatedDirs(created, signal);
    });
  }

  async readdir(relPath: string): Promise<FsEntry[]> {
    const segments = assertRelInside(relPath);
    return this.enqueueOp((signal) => this.readdirSegments(segments, signal));
  }

  async stat(relPath: string): Promise<FsStat | null> {
    const segments = assertRelInside(relPath);
    return this.enqueueOp((signal) => this.statSegments(segments, signal));
  }

  async unlink(relPath: string): Promise<void> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) return;
    const key = segments.join("/");
    await this.enqueueOp(async (signal) => {
      const removed = await this.rmInternal(segments, { recursive: false }, signal);
      if (removed) {
        this.emitWatch(key, "unlink", signal);
      }
    });
  }

  async rm(relPath: string, options: { recursive: boolean }): Promise<void> {
    const segments = assertRelInside(relPath);
    await this.enqueueOp(async (signal) => {
      const removed = await this.rmInternal(segments, options, signal);
      if (removed) {
        this.emitWatch(segments.join("/"), "unlink", signal);
      }
    });
  }

  async rename(from: string, to: string): Promise<void> {
    const fromSegments = assertRelInside(from);
    const toSegments = assertRelInside(to);
    const relFrom = fromSegments.join("/");
    const relTo = toSegments.join("/");
    if (relFrom === "" || relTo === "") {
      throw new Error(`FsPort rejects empty rename path: ${from} -> ${to}`);
    }
    if (relTo.startsWith(`${relFrom}/`)) {
      throw new Error(`FsPort cannot move directory into itself: ${from} -> ${to}`);
    }
    await this.enqueueOp(async (signal, touch) => {
      const fromStat = await this.statSegments(fromSegments, signal);
      if (!fromStat) throw new Error(`FsPort rename source missing: ${from}`);
      if (relFrom === relTo) return;
      const toExisted = this.watchers.size > 0 ? await this.pathExists(toSegments, signal) : false;
      const { created } = await this.ensureDir(dirnameSegments(toSegments), signal);
      await this.copyTreeInternal(fromSegments, toSegments, from, to, signal, touch, fromStat);
      assertNotAborted(signal, this.opTimeoutMs);
      touch();
      await this.rmInternal(fromSegments, { recursive: true }, signal);
      this.emitCreatedDirs(created, signal);
      this.emitWatch(relFrom, "unlink", signal);
      this.emitWatch(relTo, toExisted ? "change" : "add", signal);
    });
  }

  async copyFile(from: string, to: string): Promise<void> {
    const fromSegments = assertRelInside(from);
    const toSegments = assertRelInside(to);
    if (fromSegments.length === 0) throw new Error(`FsPort rejects empty file path: ${from}`);
    if (toSegments.length === 0) throw new Error(`FsPort rejects empty file path: ${to}`);
    const relTo = toSegments.join("/");
    await this.enqueueOp(async (signal) => {
      const existed = this.watchers.size > 0 ? await this.pathExists(toSegments, signal) : false;
      const created = await this.copyFileInternal(fromSegments, toSegments, from, to, signal);
      this.emitCreatedDirs(created, signal);
      this.emitWatch(relTo, existed ? "change" : "add", signal);
    });
  }

  async copyTree(from: string, to: string): Promise<void> {
    const fromSegments = assertRelInside(from);
    const toSegments = assertRelInside(to);
    const relFrom = fromSegments.join("/");
    const relTo = toSegments.join("/");
    if (relFrom === "" || relTo === "") {
      throw new Error(`FsPort rejects empty copyTree path: ${from} -> ${to}`);
    }
    if (relFrom === relTo || relTo.startsWith(`${relFrom}/`)) {
      throw new Error(`FsPort cannot copy directory into itself: ${from} -> ${to}`);
    }
    await this.enqueueOp(async (signal, touch) => {
      const fromStat = await this.statSegments(fromSegments, signal);
      if (!fromStat) throw new Error(`FsPort rename source missing: ${from}`);
      const existed = this.watchers.size > 0 ? await this.pathExists(toSegments, signal) : false;
      const { created } = await this.ensureDir(dirnameSegments(toSegments), signal);
      await this.copyTreeInternal(fromSegments, toSegments, from, to, signal, touch, fromStat);
      this.emitCreatedDirs(created, signal);
      this.emitWatch(relTo, existed ? "change" : "add", signal);
    });
  }

  watch(relPath: string, onChange: (event: FsWatchEvent) => void): () => void {
    const prefix = assertRelInside(relPath).join("/");
    const watcher: OpfsWatcher = { prefix, onChange };
    this.watchers.add(watcher);
    return () => {
      this.watchers.delete(watcher);
    };
  }
}
