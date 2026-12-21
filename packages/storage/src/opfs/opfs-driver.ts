import { ConflictError } from "../errors.js";
import type { FsEntry } from "../fs-port.js";

export const DEFAULT_LOCK_RETRY_DELAYS_MS: readonly number[] = [20, 40, 80, 160, 320];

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

export interface OpfsFileSliceResult {
  readonly size: number;
  readonly mtime: number;
  readonly data: ArrayBuffer | null;
}

export type OpfsSliceSelector = (meta: {
  readonly size: number;
  readonly mtime: number;
}) => "skip" | { readonly start: number; readonly end: number } | null;

let opChain: Promise<void> = Promise.resolve();
let cachedRoot: FileSystemDirectoryHandle | null = null;
let cachedGetDirectory: (() => Promise<FileSystemDirectoryHandle>) | null = null;
let activeOpSideEffectOccurred = false;

export function markOpfsSideEffect(): void {
  activeOpSideEffectOccurred = true;
}

export function isOpfsLockError(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === "NoModificationAllowedError";
}

export function isTransientOpfsReadError(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  return name === "NoModificationAllowedError" || name === "NotReadableError";
}

export function isInvalidHandleError(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  return name === "InvalidStateError" || name === "UnknownError";
}

function invalidateCachedRoot(): void {
  cachedRoot = null;
  cachedGetDirectory = null;
}

async function acquireRoot(): Promise<{ root: FileSystemDirectoryHandle; wasCached: boolean }> {
  const currentGetDirectory = navigator.storage?.getDirectory;
  if (cachedRoot !== null && cachedGetDirectory !== currentGetDirectory) {
    invalidateCachedRoot();
  }
  if (cachedRoot !== null) {
    return { root: cachedRoot, wasCached: true };
  }
  const root = await navigator.storage.getDirectory();
  cachedRoot = root;
  cachedGetDirectory = currentGetDirectory;
  return { root, wasCached: false };
}

async function retryTransientOpfs<T>(
  fn: () => Promise<T>,
  delaysMs: readonly number[],
  shouldRetry: (err: unknown) => boolean,
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (!shouldRetry(err) || attempt >= delaysMs.length) {
        throw err;
      }
      const delay = delaysMs[attempt++];
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
  }
}

export function retryOpfsRead<T>(fn: () => Promise<T>, delaysMs: readonly number[]): Promise<T> {
  return retryTransientOpfs(fn, delaysMs, isTransientOpfsReadError);
}

export function retryOpfsWrite<T>(fn: () => Promise<T>, delaysMs: readonly number[]): Promise<T> {
  return retryTransientOpfs(fn, delaysMs, isOpfsLockError);
}

export function enqueueOpfs<T>(fn: (root: FileSystemDirectoryHandle) => Promise<T>): Promise<T> {
  const prev = opChain;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  opChain = gate;
  return (async (): Promise<T> => {
    await prev;
    activeOpSideEffectOccurred = false;
    try {
      const { root, wasCached } = await acquireRoot();
      try {
        return await fn(root);
      } catch (err) {
        if (!isInvalidHandleError(err)) {
          throw err;
        }
        invalidateCachedRoot();
        if (!wasCached || activeOpSideEffectOccurred) {
          throw err;
        }
        const { root: freshRoot } = await acquireRoot();
        try {
          return await fn(freshRoot);
        } catch (retryErr) {
          if (isInvalidHandleError(retryErr)) {
            invalidateCachedRoot();
          }
          throw retryErr;
        }
      }
    } finally {
      activeOpSideEffectOccurred = false;
      release();
    }
  })();
}

export async function resolveOpfsDir(
  root: FileSystemDirectoryHandle,
  segments: readonly string[],
  create: boolean,
): Promise<FileSystemDirectoryHandle> {
  let dir = root;
  for (const part of segments) {
    dir = await dir.getDirectoryHandle(part, { create });
  }
  return dir;
}

export async function resolveOpfsFile(
  root: FileSystemDirectoryHandle,
  segments: readonly string[],
  create: boolean,
): Promise<FileSystemFileHandle> {
  const dir = await resolveOpfsDir(root, segments.slice(0, -1), create);
  return dir.getFileHandle(segments[segments.length - 1], { create });
}

export function readOpfsFile(
  handle: FileSystemFileHandle,
  delaysMs: readonly number[],
): Promise<File> {
  return retryOpfsRead(() => handle.getFile(), delaysMs);
}

export function readOpfsText(
  handle: FileSystemFileHandle,
  delaysMs: readonly number[],
): Promise<string> {
  return retryOpfsRead(async () => (await handle.getFile()).text(), delaysMs);
}

export function readOpfsBytes(
  handle: FileSystemFileHandle,
  delaysMs: readonly number[],
): Promise<Uint8Array> {
  return retryOpfsRead(async () => {
    const file = await handle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  }, delaysMs);
}

export async function readOpfsSlice(
  handle: FileSystemFileHandle,
  select: OpfsSliceSelector | undefined,
  delaysMs: readonly number[],
): Promise<OpfsFileSliceResult> {
  let selectFailed = false;
  return retryTransientOpfs(
    async () => {
      const file = await handle.getFile();
      const meta = { size: file.size, mtime: file.lastModified };
      let mode: ReturnType<OpfsSliceSelector> = null;
      if (select) {
        markOpfsSideEffect();
        try {
          mode = select(meta);
        } catch (err) {
          selectFailed = true;
          throw err;
        }
      }
      if (mode === "skip") {
        return { ...meta, data: null };
      }
      const data = mode
        ? await file.slice(mode.start, mode.end + 1).arrayBuffer()
        : await file.arrayBuffer();
      return { ...meta, data };
    },
    delaysMs,
    (err) => !selectFailed && isTransientOpfsReadError(err),
  );
}

export function readOpfsDir(
  dir: FileSystemDirectoryHandle,
  delaysMs: readonly number[],
): Promise<FsEntry[]> {
  return retryOpfsRead(async () => {
    const entries: FsEntry[] = [];
    for await (const handle of dir.values()) {
      entries.push({ name: handle.name, isDirectory: handle.kind === "directory" });
    }
    return entries;
  }, delaysMs);
}

function writeAllBytes(
  access: OpfsSyncAccessHandle,
  bytes: Uint8Array<ArrayBuffer>,
  startOffset: number,
): void {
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
  return data.buffer instanceof ArrayBuffer &&
    data.byteOffset === 0 &&
    data.byteLength === data.buffer.byteLength
    ? (data as Uint8Array<ArrayBuffer>)
    : new Uint8Array(data);
}

export async function writeOpfsBytes(
  handle: FileSystemFileHandle,
  data: Uint8Array,
  relPath: string,
  delaysMs: readonly number[],
): Promise<void> {
  const payload = toOwnedUint8Array(data);
  const syncHandle = handle as SyncCapableFileHandle;
  if (typeof syncHandle.createSyncAccessHandle === "function") {
    const access = await retryOpfsWrite(() => syncHandle.createSyncAccessHandle!(), delaysMs);
    markOpfsSideEffect();
    try {
      access.truncate(0);
      if (payload.byteLength > 0) {
        writeAllBytes(access, payload, 0);
      }
      access.flush();
    } finally {
      access.close();
    }
    return;
  }
  if (typeof syncHandle.createWritable === "function") {
    const writable = await retryOpfsWrite(() => syncHandle.createWritable!(), delaysMs);
    markOpfsSideEffect();
    try {
      await writable.write(payload);
      await writable.close();
    } catch (err) {
      await writable.abort().catch(() => {});
      throw err;
    }
    return;
  }
  throw new Error(`OPFS handle supports neither createSyncAccessHandle nor createWritable: ${relPath}`);
}

export async function writeOpfsBytesIfEmpty(
  handle: FileSystemFileHandle,
  data: Uint8Array,
  relPath: string,
  delaysMs: readonly number[],
): Promise<boolean> {
  const payload = toOwnedUint8Array(data);
  const syncHandle = handle as SyncCapableFileHandle;
  if (typeof syncHandle.createSyncAccessHandle === "function") {
    let access: OpfsSyncAccessHandle;
    try {
      access = await retryOpfsWrite(() => syncHandle.createSyncAccessHandle!(), delaysMs);
    } catch (err) {
      if (isOpfsLockError(err)) return false;
      throw err;
    }
    let wrote = false;
    try {
      if (access.getSize() > 0) {
        return false;
      }
      markOpfsSideEffect();
      if (payload.byteLength > 0) {
        wrote = true;
        writeAllBytes(access, payload, 0);
      }
      access.flush();
      return true;
    } catch (err) {
      if (wrote) {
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
    }
  }
  if (typeof syncHandle.createWritable === "function") {
    let existingSize = 0;
    try {
      existingSize = (await readOpfsFile(handle, delaysMs)).size;
    } catch (err) {
      if ((err as DOMException)?.name !== "NotFoundError") throw err;
    }
    if (existingSize > 0) {
      return false;
    }
    let writable: FileSystemWritableFileStream;
    try {
      writable = await retryOpfsWrite(() => syncHandle.createWritable!(), delaysMs);
    } catch (err) {
      if (isOpfsLockError(err)) return false;
      throw err;
    }
    try {
      markOpfsSideEffect();
      await writable.write(payload);
      await writable.close();
      return true;
    } catch (err) {
      await writable.abort().catch(() => {});
      throw err;
    }
  }
  throw new Error(`OPFS handle supports neither createSyncAccessHandle nor createWritable: ${relPath}`);
}

export async function appendOpfsBytes(
  handle: FileSystemFileHandle,
  relPath: string,
  data: Uint8Array,
  expectedSize: number | undefined,
  delaysMs: readonly number[],
): Promise<void> {
  const payload = toOwnedUint8Array(data);
  const syncHandle = handle as SyncCapableFileHandle;
  if (typeof syncHandle.createSyncAccessHandle === "function") {
    if (payload.byteLength === 0 && expectedSize === undefined) {
      return;
    }
    let access: OpfsSyncAccessHandle;
    try {
      access = await retryOpfsWrite(() => syncHandle.createSyncAccessHandle!(), delaysMs);
    } catch (err) {
      if (expectedSize !== undefined && isOpfsLockError(err)) {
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
      if (payload.byteLength > 0) {
        markOpfsSideEffect();
        rollbackSize = origSize;
        writeAllBytes(access, payload, origSize);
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
    return;
  }
  if (typeof syncHandle.createWritable === "function") {
    let size = 0;
    try {
      size = (await readOpfsFile(handle, delaysMs)).size;
    } catch (err) {
      if ((err as DOMException)?.name !== "NotFoundError") throw err;
    }
    if (expectedSize !== undefined && size !== expectedSize) {
      throw new ConflictError(
        `Concurrent append conflict on ${relPath}: expected size ${expectedSize}, got ${size}`,
      );
    }
    if (payload.byteLength === 0) {
      return;
    }
    let writable: FileSystemWritableFileStream;
    try {
      writable = await retryOpfsWrite(
        () => syncHandle.createWritable!({ keepExistingData: true }),
        delaysMs,
      );
    } catch (err) {
      if (expectedSize !== undefined && isOpfsLockError(err)) {
        throw new ConflictError(`Concurrent append lock conflict on ${relPath}`);
      }
      throw err;
    }
    try {
      markOpfsSideEffect();
      await writable.write({ type: "write", position: size, data: payload });
      await writable.close();
    } catch (err) {
      await writable.abort().catch(() => {});
      throw err;
    }
    return;
  }
  throw new Error(`OPFS handle supports neither createSyncAccessHandle nor createWritable: ${relPath}`);
}

export async function removeOpfsEntry(
  dir: FileSystemDirectoryHandle,
  name: string,
  recursive: boolean,
  delaysMs: readonly number[],
): Promise<boolean> {
  markOpfsSideEffect();
  return retryOpfsWrite(async () => {
    try {
      await dir.removeEntry(name, { recursive });
      return true;
    } catch (err) {
      if ((err as DOMException)?.name === "NotFoundError") return false;
      throw err;
    }
  }, delaysMs);
}
