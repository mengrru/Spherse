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
const fileQueues = new Map<string, Promise<unknown>>();

export function storageScope(): string {
  return opfsStorageScope();
}

function normalizeOpfsFilename(filename: string): string {
  return filename
    .split("/")
    .filter((segment) => segment.length > 0)
    .join("/");
}

function enqueueFileOp<T>(filename: string, fn: () => Promise<T>): Promise<T> {
  const key = normalizeOpfsFilename(filename);
  const prev = fileQueues.get(key) ?? Promise.resolve();
  const task = prev.then(fn, fn);
  let tail: Promise<void> | null = null;
  const cleanup = (): void => {
    if (fileQueues.get(key) === tail) {
      fileQueues.delete(key);
    }
  };
  tail = task.then(cleanup, cleanup);
  fileQueues.set(key, tail);
  return task;
}

export async function flushOpfsJsonWrites(): Promise<void> {
  while (fileQueues.size > 0) {
    await Promise.allSettled([...fileQueues.values()]);
  }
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
  return enqueueFileOp(filename, async () => {
    let fileHandle: FileSystemFileHandle;
    try {
      fileHandle = await resolveOpfsFile(filename, false);
    } catch (err) {
      const name = (err as DOMException)?.name;
      if (name === "NotFoundError" || name === "TypeMismatchError") return fallback;
      throw err;
    }
    const file = await fileHandle.getFile();
    const text = await file.text();
    if (text.trim().length === 0) return fallback;
    try {
      return JSON.parse(text) as T;
    } catch {
      return fallback;
    }
  });
}

export function writeOpfsJson(filename: string, value: unknown): Promise<void> {
  return enqueueFileOp(filename, async () => {
    const fileHandle = (await resolveOpfsFile(filename, true)) as SyncCapableFileHandle;
    const payload = JSON.stringify(value, null, 2);
    if (typeof fileHandle.createWritable === "function") {
      const writable = await fileHandle.createWritable();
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
      const access = await fileHandle.createSyncAccessHandle();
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
