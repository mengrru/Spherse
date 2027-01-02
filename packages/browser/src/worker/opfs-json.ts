import { OpfsFsPort } from "@spherse/storage/opfs";
import { opfsStorageScope } from "../storage-scope.js";

let rootPortPromise: Promise<OpfsFsPort> | null = null;
const pendingWrites = new Set<Promise<void>>();

export function storageScope(): string {
  return opfsStorageScope();
}

export function getWorkerOpfsRootPort(): Promise<OpfsFsPort> {
  if (!rootPortPromise) {
    rootPortPromise = OpfsFsPort.open("").catch((err) => {
      rootPortPromise = null;
      throw err;
    });
  }
  return rootPortPromise;
}

export async function flushOpfsJsonWrites(): Promise<void> {
  while (pendingWrites.size > 0) {
    await Promise.allSettled([...pendingWrites]);
  }
}

export async function readOpfsJson<T>(filename: string, fallback: T): Promise<T> {
  const port = await getWorkerOpfsRootPort();
  let text: string;
  try {
    text = await port.readFile(filename);
  } catch (err) {
    const name = (err as DOMException)?.name;
    if (name === "NotFoundError" || name === "TypeMismatchError") return fallback;
    throw err;
  }
  if (text.trim().length === 0) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export function trackOpfsWrite<T>(task: Promise<T>): Promise<T> {
  const tracked = task.then(
    () => undefined,
    () => undefined,
  );
  pendingWrites.add(tracked);
  void tracked.finally(() => {
    pendingWrites.delete(tracked);
  });
  return task;
}

export function writeOpfsJson(filename: string, value: unknown): Promise<void> {
  const payload = JSON.stringify(value, null, 2);
  const task = getWorkerOpfsRootPort().then((port) => port.writeFile(filename, payload));
  return trackOpfsWrite(task);
}
