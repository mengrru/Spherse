import { vi, type Mock } from "vitest";
import { NotFoundError } from "../../../errors.js";
import type { OpenProjectHandle } from "../../../host/open-project.js";
import type { MemoryService } from "../../../plugins/memory/memory-service.js";
import {
  LIST_LIMIT,
  SEARCH_LIMIT,
  type MemoryEntry,
  type MemoryStorePort,
} from "../../../store/memory-port.js";

export function memoryService(handle: OpenProjectHandle): MemoryService {
  const memory = handle.ctx.get("memory");
  if (!memory) throw new Error("memory service is not registered");
  return memory;
}

export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(err: unknown): void;
}

export function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

export interface FakeMemoryPort extends MemoryStorePort {
  readonly ready: Promise<void>;
  readonly gate: Deferred<void>;
  readonly close: Mock<() => void>;
}

export function createFakeMemoryPort(): FakeMemoryPort {
  let core = "";
  let isOpen = false;
  const entries = new Map<string, MemoryEntry>();
  const gate = deferred<void>();
  const ready = gate.promise.then(() => {
    isOpen = true;
  });
  gate.promise.catch(() => undefined);
  ready.catch(() => undefined);
  const assertReady = (): void => {
    if (!isOpen) throw new Error("memory store not ready");
  };
  const all = (): MemoryEntry[] => [...entries.values()];
  return {
    gate,
    ready,
    close: vi.fn(),
    async getCore() {
      await gate.promise;
      return core;
    },
    async saveCore(content) {
      await gate.promise;
      core = content;
    },
    async appendCore(content) {
      await gate.promise;
      core = core.length === 0 ? content : `${core}\n${content}`;
      return core;
    },
    count() {
      assertReady();
      return entries.size;
    },
    list(limit = LIST_LIMIT) {
      assertReady();
      return all().slice(0, limit);
    },
    save(content, tags) {
      assertReady();
      const entry: MemoryEntry = { id: `fake-${entries.size + 1}`, content, tags, kind: "fact", createdAt: 1, updatedAt: 1 };
      entries.set(entry.id, entry);
      return entry;
    },
    update(id, patch) {
      assertReady();
      const current = entries.get(id);
      if (!current) throw new NotFoundError(`memory entry "${id}" not found`);
      const next = { ...current, ...patch, updatedAt: 2 };
      entries.set(id, next);
      return next;
    },
    deleteEntry(id) {
      assertReady();
      if (!entries.delete(id)) throw new NotFoundError(`memory entry "${id}" not found`);
    },
    search(query, limit = SEARCH_LIMIT) {
      assertReady();
      const q = query.trim();
      return (q ? all().filter((entry) => entry.content.includes(q)) : all()).slice(0, limit);
    },
  };
}
