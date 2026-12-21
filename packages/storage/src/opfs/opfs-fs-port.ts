import { ConflictError } from "../errors.js";
import type { FsAppendOptions, FsEntry, FsPort, FsStat, FsWatchEvent, FsWatchEventKind } from "../fs-port.js";
import {
  appendOpfsBytes,
  DEFAULT_LOCK_RETRY_DELAYS_MS,
  enqueueOpfs,
  isOpfsLockError,
  markOpfsSideEffect,
  readOpfsBytes,
  readOpfsDir,
  readOpfsFile,
  readOpfsSlice,
  readOpfsText,
  removeOpfsEntry,
  resolveOpfsDir,
  resolveOpfsFile,
  writeOpfsBytes,
  writeOpfsBytesIfEmpty,
  type OpfsFileSliceResult,
  type OpfsSliceSelector,
} from "./opfs-driver.js";

const DRIVE_RE = /^[a-zA-Z]:/;
const textEncoder = new TextEncoder();

export interface OpfsFsPortOptions {
  readonly lockRetryDelaysMs?: readonly number[];
}

export type { OpfsFileSliceResult, OpfsSliceSelector };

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

function isMissingOrMismatch(err: unknown): boolean {
  const name = (err as DOMException)?.name;
  return name === "NotFoundError" || name === "TypeMismatchError";
}

export class OpfsFsPort implements FsPort {
  readonly capabilities = { atomicRename: false, watch: true };
  private readonly prefixSegments: readonly string[];
  private readonly lockRetryDelaysMs: readonly number[];
  private readonly watchers = new Set<OpfsWatcher>();

  private constructor(prefixSegments: readonly string[], options: OpfsFsPortOptions = {}) {
    this.prefixSegments = prefixSegments;
    this.lockRetryDelaysMs = options.lockRetryDelaysMs ?? DEFAULT_LOCK_RETRY_DELAYS_MS;
  }

  static async open(rootDirName: string, options?: OpfsFsPortOptions): Promise<OpfsFsPort> {
    const prefixSegments = rootDirName.split("/").filter((part) => part !== "");
    if (prefixSegments.length > 0) {
      await enqueueOpfs(async (root) => {
        await resolveOpfsDir(root, prefixSegments, true);
      });
    }
    return new OpfsFsPort(prefixSegments, options);
  }

  private fullSegments(segments: readonly string[]): string[] {
    return this.prefixSegments.length === 0 ? [...segments] : [...this.prefixSegments, ...segments];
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

  private async ensureDir(
    root: FileSystemDirectoryHandle,
    segments: readonly string[],
  ): Promise<{ dir: FileSystemDirectoryHandle; created: string[] }> {
    if (this.watchers.size === 0) {
      return { dir: await resolveOpfsDir(root, this.fullSegments(segments), true), created: [] };
    }
    let dir = await resolveOpfsDir(root, this.prefixSegments, true);
    const created: string[] = [];
    const acc: string[] = [];
    for (const part of segments) {
      acc.push(part);
      try {
        dir = await dir.getDirectoryHandle(part, { create: false });
      } catch (err) {
        if ((err as DOMException)?.name !== "NotFoundError") throw err;
        markOpfsSideEffect();
        dir = await dir.getDirectoryHandle(part, { create: true });
        created.push(acc.join("/"));
      }
    }
    return { dir, created };
  }

  private async fileForWrite(
    root: FileSystemDirectoryHandle,
    segments: readonly string[],
    originalRel: string,
  ): Promise<{ dir: FileSystemDirectoryHandle; handle: FileSystemFileHandle; created: string[] }> {
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${originalRel}`);
    const { dir, created } = await this.ensureDir(root, segments.slice(0, -1));
    const handle = await dir.getFileHandle(segments[segments.length - 1], { create: true });
    return { dir, handle, created };
  }

  private async entryExists(
    root: FileSystemDirectoryHandle,
    segments: readonly string[],
  ): Promise<boolean> {
    if (segments.length === 0) return true;
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await resolveOpfsDir(root, this.fullSegments(segments.slice(0, -1)), false);
    } catch (err) {
      if (isMissingOrMismatch(err)) return false;
      throw err;
    }
    const name = segments[segments.length - 1];
    try {
      await dir.getFileHandle(name, { create: false });
      return true;
    } catch (err) {
      if (!isMissingOrMismatch(err)) throw err;
    }
    try {
      await dir.getDirectoryHandle(name, { create: false });
      return true;
    } catch (err) {
      if (!isMissingOrMismatch(err)) throw err;
      return false;
    }
  }

  private async statSegments(
    root: FileSystemDirectoryHandle,
    segments: readonly string[],
  ): Promise<FsStat | null> {
    if (segments.length === 0) {
      return { isFile: false, isDirectory: true, size: 0, mtime: 0 };
    }
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await resolveOpfsDir(root, this.fullSegments(segments.slice(0, -1)), false);
    } catch (err) {
      if (isMissingOrMismatch(err)) return null;
      throw err;
    }
    const name = segments[segments.length - 1];
    try {
      const file = await dir.getFileHandle(name, { create: false });
      const blob = await readOpfsFile(file, this.lockRetryDelaysMs);
      return { isFile: true, isDirectory: false, size: blob.size, mtime: blob.lastModified };
    } catch (err) {
      if (!isMissingOrMismatch(err)) throw err;
    }
    try {
      await dir.getDirectoryHandle(name, { create: false });
      return { isFile: false, isDirectory: true, size: 0, mtime: 0 };
    } catch (err) {
      if (!isMissingOrMismatch(err)) throw err;
      return null;
    }
  }

  private async rmInternal(
    root: FileSystemDirectoryHandle,
    segments: readonly string[],
    recursive: boolean,
  ): Promise<boolean> {
    if (segments.length === 0) return false;
    try {
      const dir = await resolveOpfsDir(root, this.fullSegments(segments.slice(0, -1)), false);
      return await removeOpfsEntry(dir, segments[segments.length - 1], recursive, this.lockRetryDelaysMs);
    } catch (err) {
      if ((err as DOMException)?.name !== "NotFoundError") throw err;
      return false;
    }
  }

  private async copyFileInternal(
    root: FileSystemDirectoryHandle,
    fromSegments: readonly string[],
    toSegments: readonly string[],
    originalTo: string,
  ): Promise<string[]> {
    const src = await resolveOpfsFile(root, this.fullSegments(fromSegments), false);
    const data = await readOpfsBytes(src, this.lockRetryDelaysMs);
    const existed = await this.entryExists(root, toSegments);
    const { dir, handle, created } = await this.fileForWrite(root, toSegments, originalTo);
    try {
      await writeOpfsBytes(handle, data, originalTo, this.lockRetryDelaysMs);
    } catch (err) {
      if (!existed && !isOpfsLockError(err)) {
        await removeOpfsEntry(dir, toSegments[toSegments.length - 1], false, this.lockRetryDelaysMs).catch(
          () => {},
        );
      }
      throw err;
    }
    return created;
  }

  private async copyTreeInternal(
    root: FileSystemDirectoryHandle,
    fromSegments: readonly string[],
    toSegments: readonly string[],
    originalFrom: string,
    originalTo: string,
    knownFromStat?: FsStat,
  ): Promise<void> {
    const fromStat = knownFromStat ?? (await this.statSegments(root, fromSegments));
    if (!fromStat) throw new Error(`FsPort copyTree source missing: ${originalFrom}`);
    if (fromStat.isFile) {
      await this.copyFileInternal(root, fromSegments, toSegments, originalTo);
      return;
    }
    const srcDir = await resolveOpfsDir(root, this.fullSegments(fromSegments), false);
    const entries = await readOpfsDir(srcDir, this.lockRetryDelaysMs);
    await resolveOpfsDir(root, this.fullSegments(toSegments), true);
    for (const entry of entries) {
      await this.copyTreeInternal(
        root,
        [...fromSegments, entry.name],
        [...toSegments, entry.name],
        originalFrom,
        originalTo,
      );
    }
  }

  async destroy(): Promise<void> {
    await enqueueOpfs(async (root) => {
      this.watchers.clear();
      if (this.prefixSegments.length === 0) return;
      let parent: FileSystemDirectoryHandle;
      try {
        parent = await resolveOpfsDir(root, this.prefixSegments.slice(0, -1), false);
      } catch (err) {
        if ((err as DOMException)?.name === "NotFoundError") return;
        throw err;
      }
      await removeOpfsEntry(
        parent,
        this.prefixSegments[this.prefixSegments.length - 1],
        true,
        this.lockRetryDelaysMs,
      );
    });
  }

  async readFile(relPath: string): Promise<string> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${relPath}`);
    return enqueueOpfs(async (root) => {
      const handle = await resolveOpfsFile(root, this.fullSegments(segments), false);
      return readOpfsText(handle, this.lockRetryDelaysMs);
    });
  }

  async readBinaryFile(relPath: string): Promise<Uint8Array> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${relPath}`);
    return enqueueOpfs(async (root) => {
      const handle = await resolveOpfsFile(root, this.fullSegments(segments), false);
      return readOpfsBytes(handle, this.lockRetryDelaysMs);
    });
  }

  async readFileSlice(relPath: string, select?: OpfsSliceSelector): Promise<OpfsFileSliceResult | null> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) return null;
    return enqueueOpfs(async (root) => {
      let handle: FileSystemFileHandle;
      try {
        handle = await resolveOpfsFile(root, this.fullSegments(segments), false);
      } catch (err) {
        if (isMissingOrMismatch(err)) return null;
        throw err;
      }
      return readOpfsSlice(handle, select, this.lockRetryDelaysMs);
    });
  }

  private async writeBytesWithCleanup(
    segments: readonly string[],
    data: Uint8Array,
    relPath: string,
  ): Promise<void> {
    const key = segments.join("/");
    const result = await enqueueOpfs(async (root) => {
      const existed = await this.entryExists(root, segments);
      const { dir, handle, created } = await this.fileForWrite(root, segments, relPath);
      try {
        await writeOpfsBytes(handle, data, relPath, this.lockRetryDelaysMs);
      } catch (err) {
        if (!existed && !isOpfsLockError(err)) {
          await removeOpfsEntry(dir, segments[segments.length - 1], false, this.lockRetryDelaysMs).catch(
            () => {},
          );
        }
        throw err;
      }
      return { created, kind: (existed ? "change" : "add") as FsWatchEventKind };
    });
    this.emitCreatedDirs(result.created);
    this.emitWatch(key, result.kind);
  }

  async writeFile(relPath: string, content: string): Promise<void> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${relPath}`);
    await this.writeBytesWithCleanup(segments, textEncoder.encode(content), relPath);
  }

  async writeBinaryFile(relPath: string, data: Uint8Array): Promise<void> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${relPath}`);
    await this.writeBytesWithCleanup(segments, data, relPath);
  }

  async writeFileIfMissing(relPath: string, content: string): Promise<boolean> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${relPath}`);
    const key = segments.join("/");
    const bytes = textEncoder.encode(content);
    const created = await enqueueOpfs<string[] | null>(async (root) => {
      try {
        await resolveOpfsFile(root, this.fullSegments(segments), false);
        return null;
      } catch (err) {
        if ((err as DOMException)?.name !== "NotFoundError") throw err;
      }
      const { dir, handle, created: createdDirs } = await this.fileForWrite(root, segments, relPath);
      let written: boolean;
      try {
        written = await writeOpfsBytesIfEmpty(handle, bytes, relPath, this.lockRetryDelaysMs);
      } catch (err) {
        if (!isOpfsLockError(err)) {
          await removeOpfsEntry(dir, segments[segments.length - 1], false, this.lockRetryDelaysMs).catch(
            () => {},
          );
        }
        throw err;
      }
      return written ? createdDirs : null;
    });
    if (!created) return false;
    this.emitCreatedDirs(created);
    this.emitWatch(key, "add");
    return true;
  }

  async appendFile(relPath: string, content: string, options?: FsAppendOptions): Promise<void> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) throw new Error(`FsPort rejects empty file path: ${relPath}`);
    const key = segments.join("/");
    const expectedSize = options?.expectedSize;
    const bytes = textEncoder.encode(content);
    const result = await enqueueOpfs(async (root) => {
      const existed = this.watchers.size > 0 ? await this.entryExists(root, segments) : false;
      let handle: FileSystemFileHandle;
      let created: string[] = [];
      if (expectedSize !== undefined && expectedSize > 0) {
        try {
          handle = await resolveOpfsFile(root, this.fullSegments(segments), false);
        } catch (err) {
          if ((err as DOMException)?.name === "NotFoundError") {
            throw new ConflictError(
              `Concurrent append conflict on ${relPath}: expected size ${expectedSize}, got 0`,
            );
          }
          throw err;
        }
      } else {
        const opened = await this.fileForWrite(root, segments, relPath);
        handle = opened.handle;
        created = opened.created;
      }
      await appendOpfsBytes(handle, relPath, bytes, expectedSize, this.lockRetryDelaysMs);
      return { created, kind: (existed ? "change" : "add") as FsWatchEventKind };
    });
    this.emitCreatedDirs(result.created);
    this.emitWatch(key, result.kind);
  }

  async mkdirp(relPath: string): Promise<void> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) return;
    const created = await enqueueOpfs(async (root) => {
      const res = await this.ensureDir(root, segments);
      return res.created;
    });
    this.emitCreatedDirs(created);
  }

  async readdir(relPath: string): Promise<FsEntry[]> {
    const segments = assertRelInside(relPath);
    return enqueueOpfs(async (root) => {
      const dir = await resolveOpfsDir(root, this.fullSegments(segments), false);
      return readOpfsDir(dir, this.lockRetryDelaysMs);
    });
  }

  async stat(relPath: string): Promise<FsStat | null> {
    const segments = assertRelInside(relPath);
    return enqueueOpfs(async (root) => this.statSegments(root, segments));
  }

  async unlink(relPath: string): Promise<void> {
    const segments = assertRelInside(relPath);
    if (segments.length === 0) return;
    const key = segments.join("/");
    const removed = await enqueueOpfs((root) => this.rmInternal(root, segments, false));
    if (removed) {
      this.emitWatch(key, "unlink");
    }
  }

  async rm(relPath: string, options: { recursive: boolean }): Promise<void> {
    const segments = assertRelInside(relPath);
    const removed = await enqueueOpfs((root) => this.rmInternal(root, segments, options.recursive));
    if (removed) {
      this.emitWatch(segments.join("/"), "unlink");
    }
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
    const result = await enqueueOpfs(async (root) => {
      const fromStat = await this.statSegments(root, fromSegments);
      if (!fromStat) throw new Error(`FsPort rename source missing: ${from}`);
      if (relFrom === relTo) return null;
      const toExisted = this.watchers.size > 0 ? await this.entryExists(root, toSegments) : false;
      const { created } = await this.ensureDir(root, toSegments.slice(0, -1));
      await this.copyTreeInternal(root, fromSegments, toSegments, from, to, fromStat);
      await this.rmInternal(root, fromSegments, true);
      return { created, toKind: (toExisted ? "change" : "add") as FsWatchEventKind };
    });
    if (!result) return;
    this.emitCreatedDirs(result.created);
    this.emitWatch(relFrom, "unlink");
    this.emitWatch(relTo, result.toKind);
  }

  async copyFile(from: string, to: string): Promise<void> {
    const fromSegments = assertRelInside(from);
    const toSegments = assertRelInside(to);
    if (fromSegments.length === 0) throw new Error(`FsPort rejects empty file path: ${from}`);
    if (toSegments.length === 0) throw new Error(`FsPort rejects empty file path: ${to}`);
    const relTo = toSegments.join("/");
    const result = await enqueueOpfs(async (root) => {
      const existed = this.watchers.size > 0 ? await this.entryExists(root, toSegments) : false;
      const created = await this.copyFileInternal(root, fromSegments, toSegments, to);
      return { created, kind: (existed ? "change" : "add") as FsWatchEventKind };
    });
    this.emitCreatedDirs(result.created);
    this.emitWatch(relTo, result.kind);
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
    const result = await enqueueOpfs(async (root) => {
      const fromStat = await this.statSegments(root, fromSegments);
      if (!fromStat) throw new Error(`FsPort copyTree source missing: ${from}`);
      const existed = this.watchers.size > 0 ? await this.entryExists(root, toSegments) : false;
      const { created } = await this.ensureDir(root, toSegments.slice(0, -1));
      await this.copyTreeInternal(root, fromSegments, toSegments, from, to, fromStat);
      return { created, kind: (existed ? "change" : "add") as FsWatchEventKind };
    });
    this.emitCreatedDirs(result.created);
    this.emitWatch(relTo, result.kind);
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
