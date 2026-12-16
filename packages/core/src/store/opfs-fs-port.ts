import { ConflictError } from "../errors.js";
import type { FsAppendOptions, FsEntry, FsPort, FsStat, FsWatchEvent, FsWatchEventKind } from "./fs-port.js";

const DRIVE_RE = /^[a-zA-Z]:/;
const textEncoder = new TextEncoder();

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
  private readonly root: FileSystemDirectoryHandle;
  private readonly rootName: string;
  private readonly watchers = new Set<OpfsWatcher>();
  private readonly pathChains = new Map<string, Promise<unknown>>();
  private treeChain: Promise<void> = Promise.resolve();
  private activeTreeBarrier: Promise<void> | null = null;

  private constructor(root: FileSystemDirectoryHandle, rootName: string) {
    this.root = root;
    this.rootName = rootName;
  }

  private async withPathLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    while (this.activeTreeBarrier) {
      await this.activeTreeBarrier;
    }
    const prev = this.pathChains.get(key) ?? Promise.resolve();
    const task = prev.then(fn, fn);
    let tail: Promise<void> | null = null;
    const cleanup = (): void => {
      if (this.pathChains.get(key) === tail) {
        this.pathChains.delete(key);
      }
    };
    tail = task.then(cleanup, cleanup);
    this.pathChains.set(key, tail);
    return task;
  }

  private async withPathPairLock<T>(keyA: string, keyB: string, fn: () => Promise<T>): Promise<T> {
    if (keyA === keyB) return this.withPathLock(keyA, fn);
    while (this.activeTreeBarrier) {
      await this.activeTreeBarrier;
    }
    const prevA = this.pathChains.get(keyA) ?? Promise.resolve();
    const prevB = this.pathChains.get(keyB) ?? Promise.resolve();
    const task = Promise.allSettled([prevA, prevB]).then(() => fn());
    let tail: Promise<void> | null = null;
    const cleanup = (): void => {
      if (this.pathChains.get(keyA) === tail) {
        this.pathChains.delete(keyA);
      }
      if (this.pathChains.get(keyB) === tail) {
        this.pathChains.delete(keyB);
      }
    };
    tail = task.then(cleanup, cleanup);
    this.pathChains.set(keyA, tail);
    this.pathChains.set(keyB, tail);
    return task;
  }

  private withTreeLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      let releaseBarrier!: () => void;
      const barrier = new Promise<void>((resolve) => {
        releaseBarrier = resolve;
      });
      this.activeTreeBarrier = barrier;
      try {
        while (this.pathChains.size > 0) {
          await Promise.allSettled([...this.pathChains.values()]);
        }
        return await fn();
      } finally {
        if (this.activeTreeBarrier === barrier) {
          this.activeTreeBarrier = null;
        }
        releaseBarrier();
      }
    };
    const task = this.treeChain.then(run, run);
    this.treeChain = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  static async open(rootDirName: string): Promise<OpfsFsPort> {
    const opfsRoot = await navigator.storage.getDirectory();
    let root: FileSystemDirectoryHandle = opfsRoot;
    for (const part of rootDirName.split("/")) {
      if (part === "") continue;
      root = await root.getDirectoryHandle(part, { create: true });
    }
    return new OpfsFsPort(root, rootDirName);
  }

  async destroy(): Promise<void> {
    await this.withTreeLock(async () => {
      this.watchers.clear();
      const segments = this.rootName.split("/").filter((part) => part !== "");
      if (segments.length === 0) return;
      const opfsRoot = await navigator.storage.getDirectory();
      let parent: FileSystemDirectoryHandle = opfsRoot;
      for (const part of segments.slice(0, -1)) {
        parent = await parent.getDirectoryHandle(part);
      }
      await parent.removeEntry(segments[segments.length - 1], { recursive: true });
    });
  }

  private emitWatch(relPath: string, kind: FsWatchEventKind): void {
    if (relPath === "" || this.watchers.size === 0) return;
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

  private emitCreatedDirs(created: readonly string[]): void {
    for (const rel of created) {
      this.emitWatch(rel, "add");
    }
  }

  private async dirFor(segments: string[], create: boolean): Promise<FileSystemDirectoryHandle> {
    let dir = this.root;
    for (const part of segments) {
      dir = await dir.getDirectoryHandle(part, { create });
    }
    return dir;
  }

  private async ensureDir(segments: string[]): Promise<{ dir: FileSystemDirectoryHandle; created: string[] }> {
    if (this.watchers.size === 0) {
      return { dir: await this.dirFor(segments, true), created: [] };
    }
    let dir = this.root;
    const created: string[] = [];
    const acc: string[] = [];
    for (const part of segments) {
      acc.push(part);
      try {
        dir = await dir.getDirectoryHandle(part, { create: false });
      } catch (err) {
        if ((err as DOMException)?.name !== "NotFoundError") throw err;
        dir = await dir.getDirectoryHandle(part, { create: true });
        created.push(acc.join("/"));
      }
    }
    return { dir, created };
  }

  private async fileForRead(segments: string[], originalRel: string): Promise<FileSystemFileHandle> {
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${originalRel}`);
    const dir = await this.dirFor(dirnameSegments(segments), false);
    return dir.getFileHandle(segments[segments.length - 1], { create: false });
  }

  private async fileForWrite(
    segments: string[],
    originalRel: string,
  ): Promise<{ handle: FileSystemFileHandle; created: string[] }> {
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${originalRel}`);
    const { dir, created } = await this.ensureDir(dirnameSegments(segments));
    const handle = await dir.getFileHandle(segments[segments.length - 1], { create: true });
    return { handle, created };
  }

  private async statSegments(segments: string[]): Promise<FsStat | null> {
    if (segments.length === 0) {
      return { isFile: false, isDirectory: true, size: 0, mtime: 0 };
    }
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await this.dirFor(dirnameSegments(segments), false);
    } catch (err) {
      if ((err as DOMException)?.name === "NotFoundError") return null;
      throw err;
    }
    const name = segments[segments.length - 1];
    try {
      const file = await dir.getFileHandle(name);
      const blob = await file.getFile();
      return { isFile: true, isDirectory: false, size: blob.size, mtime: blob.lastModified };
    } catch (err) {
      const name_ = (err as DOMException)?.name;
      if (name_ !== "NotFoundError" && name_ !== "TypeMismatchError") throw err;
    }
    try {
      await dir.getDirectoryHandle(name);
      return { isFile: false, isDirectory: true, size: 0, mtime: 0 };
    } catch (err) {
      const name_ = (err as DOMException)?.name;
      if (name_ !== "NotFoundError" && name_ !== "TypeMismatchError") throw err;
      return null;
    }
  }

  private async pathExists(segments: string[]): Promise<boolean> {
    return (await this.statSegments(segments)) !== null;
  }

  private async readdirSegments(segments: string[]): Promise<FsEntry[]> {
    const dir = segments.length === 0 ? this.root : await this.dirFor(segments, false);
    const entries: FsEntry[] = [];
    for await (const handle of dir.values()) {
      entries.push({ name: handle.name, isDirectory: handle.kind === "directory" });
    }
    return entries;
  }

  private async writeTextInternal(segments: string[], content: string, originalRel: string): Promise<string[]> {
    const { handle, created } = await this.fileForWrite(segments, originalRel);
    const syncHandle = handle as SyncCapableFileHandle;
    if (typeof syncHandle.createWritable === "function") {
      const writable = await syncHandle.createWritable();
      try {
        await writable.write(content);
        await writable.close();
      } catch (err) {
        await writable.abort().catch(() => {});
        throw err;
      }
      return created;
    }
    if (typeof syncHandle.createSyncAccessHandle === "function") {
      const access = await syncHandle.createSyncAccessHandle();
      try {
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
  ): Promise<string[]> {
    const { handle, created } = await this.fileForWrite(segments, originalRel);
    const payload = toOwnedUint8Array(data);
    const syncHandle = handle as SyncCapableFileHandle;
    if (typeof syncHandle.createWritable === "function") {
      let writable: FileSystemWritableFileStream | undefined;
      try {
        writable = await syncHandle.createWritable();
        await writable.write(payload);
        await writable.close();
      } catch (err) {
        await writable?.abort().catch(() => {});
        if (!existed) {
          await this.rmInternal(segments, { recursive: false }).catch(() => {});
        }
        throw err;
      }
      return created;
    }
    if (typeof syncHandle.createSyncAccessHandle === "function") {
      let access: OpfsSyncAccessHandle | undefined;
      try {
        access = await syncHandle.createSyncAccessHandle();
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
        if (!existed) {
          await this.rmInternal(segments, { recursive: false }).catch(() => {});
        }
        throw err;
      }
      return created;
    }
    if (!existed) {
      await this.rmInternal(segments, { recursive: false }).catch(() => {});
    }
    throw new Error(`OPFS handle supports neither createWritable nor createSyncAccessHandle: ${originalRel}`);
  }

  private async rmInternal(segments: string[], options: { recursive: boolean }): Promise<boolean> {
    if (segments.length === 0) return false;
    try {
      const dir = await this.dirFor(dirnameSegments(segments), false);
      await dir.removeEntry(segments[segments.length - 1], { recursive: options.recursive });
      return true;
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
  ): Promise<string[]> {
    const handle = await this.fileForRead(fromSegments, originalFrom);
    const file = await handle.getFile();
    const data = new Uint8Array(await file.arrayBuffer());
    const existed = await this.pathExists(toSegments);
    return this.writeBinaryInternal(toSegments, data, originalTo, existed);
  }

  private async copyTreeInternal(
    fromSegments: string[],
    toSegments: string[],
    originalFrom: string,
    originalTo: string,
    knownFromStat?: FsStat,
  ): Promise<void> {
    const fromStat = knownFromStat ?? (await this.statSegments(fromSegments));
    if (!fromStat) throw new Error(`FsPort copyTree source missing: ${originalFrom}`);
    if (fromStat.isFile) {
      await this.copyFileInternal(fromSegments, toSegments, originalFrom, originalTo);
      return;
    }
    const entries = await this.readdirSegments(fromSegments);
    await this.dirFor(toSegments, true);
    for (const entry of entries) {
      await this.copyTreeInternal(
        [...fromSegments, entry.name],
        [...toSegments, entry.name],
        originalFrom,
        originalTo,
      );
    }
  }

  async readFile(relPath: string): Promise<string> {
    const segments = assertRelInside(relPath);
    return this.withPathLock(segments.join("/"), async () => {
      const handle = await this.fileForRead(segments, relPath);
      return (await handle.getFile()).text();
    });
  }

  async readBinaryFile(relPath: string): Promise<Uint8Array> {
    const segments = assertRelInside(relPath);
    return this.withPathLock(segments.join("/"), async () => {
      const handle = await this.fileForRead(segments, relPath);
      const file = await handle.getFile();
      return new Uint8Array(await file.arrayBuffer());
    });
  }

  async writeFile(relPath: string, content: string): Promise<void> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${relPath}`);
    const key = segments.join("/");
    await this.withPathLock(key, async () => {
      const existed = this.watchers.size > 0 ? await this.pathExists(segments) : false;
      const created = await this.writeTextInternal(segments, content, relPath);
      this.emitCreatedDirs(created);
      this.emitWatch(key, existed ? "change" : "add");
    });
  }

  async writeBinaryFile(relPath: string, data: Uint8Array): Promise<void> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${relPath}`);
    const key = segments.join("/");
    await this.withPathLock(key, async () => {
      const existed = await this.pathExists(segments);
      const created = await this.writeBinaryInternal(segments, data, relPath, existed);
      this.emitCreatedDirs(created);
      this.emitWatch(key, existed ? "change" : "add");
    });
  }

  async writeFileIfMissing(relPath: string, content: string): Promise<boolean> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${relPath}`);
    const key = segments.join("/");
    return this.withPathLock(key, async () => {
      try {
        await this.fileForRead(segments, relPath);
        return false;
      } catch (err) {
        if ((err as DOMException)?.name !== "NotFoundError") throw err;
      }
      const { handle, created } = await this.fileForWrite(segments, relPath);
      const syncHandle = handle as SyncCapableFileHandle;
      if (content.length > 0 && typeof syncHandle.createSyncAccessHandle === "function") {
        const bytes = textEncoder.encode(content);
        let access: OpfsSyncAccessHandle;
        try {
          access = await syncHandle.createSyncAccessHandle();
        } catch (err) {
          if ((err as DOMException)?.name === "NoModificationAllowedError") {
            return false;
          }
          throw err;
        }
        let wrote = false;
        let failedAfterWrite = false;
        try {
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
          if (failedAfterWrite) {
            await this.rmInternal(segments, { recursive: false }).catch(() => {});
          }
        }
        this.emitCreatedDirs(created);
        this.emitWatch(key, "add");
        return true;
      }
      if (typeof syncHandle.createWritable === "function") {
        const writable = await syncHandle.createWritable();
        try {
          await writable.write(content);
          await writable.close();
        } catch (err) {
          await writable.abort().catch(() => {});
          await this.rmInternal(segments, { recursive: false }).catch(() => {});
          throw err;
        }
      } else if (typeof syncHandle.createSyncAccessHandle === "function") {
        let access: OpfsSyncAccessHandle;
        try {
          access = await syncHandle.createSyncAccessHandle();
        } catch (err) {
          if ((err as DOMException)?.name === "NoModificationAllowedError") {
            return false;
          }
          throw err;
        }
        try {
          access.truncate(0);
          access.flush();
        } finally {
          access.close();
        }
      } else {
        throw new Error(`OPFS handle supports neither createWritable nor createSyncAccessHandle: ${relPath}`);
      }
      this.emitCreatedDirs(created);
      this.emitWatch(key, "add");
      return true;
    });
  }

  async appendFile(relPath: string, content: string, options?: FsAppendOptions): Promise<void> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${relPath}`);
    const key = segments.join("/");
    const expectedSize = options?.expectedSize;
    await this.withPathLock(key, async () => {
      const existed = this.watchers.size > 0 ? await this.pathExists(segments) : false;
      let handle: FileSystemFileHandle;
      let created: string[] = [];
      if (expectedSize !== undefined && expectedSize > 0) {
        try {
          handle = await this.fileForRead(segments, relPath);
        } catch (err) {
          if ((err as DOMException)?.name === "NotFoundError") {
            throw new ConflictError(
              `Concurrent append conflict on ${relPath}: expected size ${expectedSize}, got 0`,
            );
          }
          throw err;
        }
      } else {
        const opened = await this.fileForWrite(segments, relPath);
        handle = opened.handle;
        created = opened.created;
      }
      const syncHandle = handle as SyncCapableFileHandle;
      if (typeof syncHandle.createSyncAccessHandle === "function") {
        const bytes = textEncoder.encode(content);
        if (bytes.byteLength > 0 || expectedSize !== undefined) {
          let access: OpfsSyncAccessHandle;
          try {
            access = await syncHandle.createSyncAccessHandle();
          } catch (err) {
            if (expectedSize !== undefined && (err as DOMException)?.name === "NoModificationAllowedError") {
              throw new ConflictError(`Concurrent append lock conflict on ${relPath}`);
            }
            throw err;
          }
          let rollbackSize: number | null = null;
          try {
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
        this.emitCreatedDirs(created);
        this.emitWatch(key, existed ? "change" : "add");
        return;
      }
      let size = 0;
      try {
        size = (await handle.getFile()).size;
      } catch (err) {
        if ((err as DOMException)?.name !== "NotFoundError") throw err;
      }
      if (expectedSize !== undefined && size !== expectedSize) {
        throw new ConflictError(
          `Concurrent append conflict on ${relPath}: expected size ${expectedSize}, got ${size}`,
        );
      }
      if (content.length === 0) {
        this.emitCreatedDirs(created);
        this.emitWatch(key, existed ? "change" : "add");
        return;
      }
      const writable = await handle.createWritable({ keepExistingData: true });
      try {
        await writable.write({ type: "write", position: size, data: content });
        await writable.close();
      } catch (err) {
        await writable.abort().catch(() => {});
        throw err;
      }
      this.emitCreatedDirs(created);
      this.emitWatch(key, existed ? "change" : "add");
    });
  }

  async mkdirp(relPath: string): Promise<void> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) return;
    await this.withPathLock(segments.join("/"), async () => {
      const { created } = await this.ensureDir(segments);
      this.emitCreatedDirs(created);
    });
  }

  async readdir(relPath: string): Promise<FsEntry[]> {
    const segments = assertRelInside(relPath);
    return this.withPathLock(segments.join("/"), () => this.readdirSegments(segments));
  }

  async stat(relPath: string): Promise<FsStat | null> {
    const segments = assertRelInside(relPath);
    return this.withPathLock(segments.join("/"), () => this.statSegments(segments));
  }

  async unlink(relPath: string): Promise<void> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) return;
    const key = segments.join("/");
    await this.withPathLock(key, async () => {
      let removed = false;
      try {
        const dir = await this.dirFor(dirnameSegments(segments), false);
        await dir.removeEntry(segments[segments.length - 1]);
        removed = true;
      } catch (err) {
        if ((err as DOMException)?.name !== "NotFoundError") throw err;
      }
      if (removed) {
        this.emitWatch(key, "unlink");
      }
    });
  }

  async rm(relPath: string, options: { recursive: boolean }): Promise<void> {
    const segments = assertRelInside(relPath);
    await this.withTreeLock(async () => {
      const removed = await this.rmInternal(segments, options);
      if (removed) {
        this.emitWatch(segments.join("/"), "unlink");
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
    await this.withTreeLock(async () => {
      const fromStat = await this.statSegments(fromSegments);
      if (!fromStat) throw new Error(`FsPort rename source missing: ${from}`);
      if (relFrom === relTo) return;
      const toExisted = this.watchers.size > 0 ? await this.pathExists(toSegments) : false;
      const { created } = await this.ensureDir(dirnameSegments(toSegments));
      await this.copyTreeInternal(fromSegments, toSegments, from, to, fromStat);
      await this.rmInternal(fromSegments, { recursive: true });
      this.emitCreatedDirs(created);
      this.emitWatch(relFrom, "unlink");
      this.emitWatch(relTo, toExisted ? "change" : "add");
    });
  }

  async copyFile(from: string, to: string): Promise<void> {
    const fromSegments = assertRelInside(from);
    const toSegments = assertRelInside(to);
    if (fromSegments.length === 0) throw new Error(`FsPort rejects empty file path: ${from}`);
    if (toSegments.length === 0) throw new Error(`FsPort rejects empty file path: ${to}`);
    const relFrom = fromSegments.join("/");
    const relTo = toSegments.join("/");
    await this.withPathPairLock(relFrom, relTo, async () => {
      const existed = this.watchers.size > 0 ? await this.pathExists(toSegments) : false;
      const created = await this.copyFileInternal(fromSegments, toSegments, from, to);
      this.emitCreatedDirs(created);
      this.emitWatch(relTo, existed ? "change" : "add");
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
    await this.withTreeLock(async () => {
      const fromStat = await this.statSegments(fromSegments);
      if (!fromStat) throw new Error(`FsPort rename source missing: ${from}`);
      const existed = this.watchers.size > 0 ? await this.pathExists(toSegments) : false;
      const { created } = await this.ensureDir(dirnameSegments(toSegments));
      await this.copyTreeInternal(fromSegments, toSegments, from, to, fromStat);
      this.emitCreatedDirs(created);
      this.emitWatch(relTo, existed ? "change" : "add");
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
