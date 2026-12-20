import { isOpfsLockError, isTransientOpfsReadError, retryOnOpfsLock } from "../opfs-lock-retry.js";
import { opfsStorageScope } from "../storage-scope.js";

interface OpfsSyncAccessHandle {
  truncate(newSize: number): void;
  write(buffer: BufferSource, options?: { at?: number }): number;
  flush(): void;
  close(): void;
}

type SyncCapableFileHandle = FileSystemFileHandle & {
  createSyncAccessHandle?: () => Promise<OpfsSyncAccessHandle>;
  createWritable?: FileSystemFileHandle["createWritable"];
};

const textEncoder = new TextEncoder();
let opChain: Promise<void> = Promise.resolve();

export function storageScope(): string {
  return opfsStorageScope();
}

function enqueueOp<T>(fn: () => Promise<T>): Promise<T> {
  const task = opChain.then(fn, fn);
  opChain = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

export async function flushOpfsJsonWrites(): Promise<void> {
  await opChain;
}

function writeAllBytes(access: OpfsSyncAccessHandle, bytes: Uint8Array<ArrayBuffer>): void {
  let written = 0;
  while (written < bytes.byteLength) {
    const view = written === 0 ? bytes : bytes.subarray(written);
    const count = access.write(view, { at: written });
    if (count <= 0) {
      throw new Error("OPFS sync write made no progress");
    }
    written += count;
  }
}

async function resolveOpfsFile(filename: string, create: boolean): Promise<FileSystemFileHandle> {
  const root = await navigator.storage.getDirectory();
  const segments = filename.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 0) throw new Error("opfs filename is empty");
  let dir: FileSystemDirectoryHandle = root;
  for (const segment of segments.slice(0, -1)) {
    dir = await dir.getDirectoryHandle(segment, { create });
  }
  return dir.getFileHandle(segments[segments.length - 1], { create });
}

export function readOpfsJson<T>(filename: string, fallback: T): Promise<T> {
  return enqueueOp(async () => {
    let fileHandle: FileSystemFileHandle;
    try {
      fileHandle = await resolveOpfsFile(filename, false);
    } catch (err) {
      const name = (err as DOMException)?.name;
      if (name === "NotFoundError" || name === "TypeMismatchError") return fallback;
      throw err;
    }
    const text = await retryOnOpfsLock(
      async () => {
        const file = await fileHandle.getFile();
        return file.text();
      },
      undefined,
      isTransientOpfsReadError,
    );
    if (text.trim().length === 0) return fallback;
    try {
      return JSON.parse(text) as T;
    } catch {
      return fallback;
    }
  });
}

export function writeOpfsJson(filename: string, value: unknown): Promise<void> {
  return enqueueOp(async () => {
    const fileHandle = (await resolveOpfsFile(filename, true)) as SyncCapableFileHandle;
    const payload = JSON.stringify(value, null, 2);
    if (typeof fileHandle.createWritable === "function") {
      const writable = await retryOnOpfsLock(
        () => fileHandle.createWritable!(),
        undefined,
        isOpfsLockError,
      );
      try {
        await writable.write(payload);
        await writable.close();
      } catch (err) {
        await writable.abort().catch(() => {});
        throw err;
      }
      return;
    }
    if (typeof fileHandle.createSyncAccessHandle === "function") {
      const access = await retryOnOpfsLock(
        () => fileHandle.createSyncAccessHandle!(),
        undefined,
        isOpfsLockError,
      );
      try {
        const bytes = textEncoder.encode(payload);
        access.truncate(0);
        if (bytes.byteLength > 0) {
          writeAllBytes(access, bytes);
        }
        access.flush();
      } finally {
        access.close();
      }
      return;
    }
    throw new Error(`OPFS handle supports neither createWritable nor createSyncAccessHandle: ${filename}`);
  });
}
