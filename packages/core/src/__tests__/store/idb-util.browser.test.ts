import { describe, expect, it, vi } from "vitest";
import type { FsPort } from "../../store/fs-port.js";
import type { Logger } from "../../logger.js";
import { IdbMemoryStore } from "../../store/idb-memory-store.js";
import { IdbSessionStore } from "../../store/idb-session-store.js";
import { deleteDatabase, openDatabase } from "../../store/idb-util.js";
import type { SessionEvent } from "../../services/sessions/events.js";

function rawOpen(name: string, version: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("the raw open was blocked"));
  });
}

async function dbVersion(name: string): Promise<number | undefined> {
  return (await indexedDB.databases()).find((database) => database.name === name)?.version;
}

function deleteOutcome(name: string): Promise<"deleted" | "blocked"> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve("blocked"), 2000);
    const request = indexedDB.deleteDatabase(name);
    request.onblocked = () => {
      clearTimeout(timer);
      resolve("blocked");
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      resolve("deleted");
    };
    request.onerror = () => {
      clearTimeout(timer);
      resolve("deleted");
    };
  });
}

function recordingLogger(): { logger: Logger; messages: string[] } {
  const messages: string[] = [];
  const record = (obj: unknown, msg?: string): void => {
    messages.push(msg ?? JSON.stringify(obj));
  };
  const logger = {
    level: "silent",
    info: record,
    warn: record,
    error: record,
    debug: () => undefined,
    trace: () => undefined,
    fatal: record,
  } as unknown as Logger;
  return { logger, messages };
}

const event = (seq: number): SessionEvent =>
  ({
    type: "user/message",
    seq,
    time: Date.now(),
    data: { message: { role: "user", content: "hi", timestamp: Date.now() } },
  }) as unknown as SessionEvent;

const memoryFsPort = {
  readFile: async () => {
    throw Object.assign(new Error("missing"), { name: "NotFoundError" });
  },
  mkdirp: async () => undefined,
  writeFile: async () => undefined,
} as unknown as FsPort;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("openDatabase", () => {
  it("closes its own connection when another connection asks for a version change", async () => {
    const name = `idb-util-${crypto.randomUUID()}`;
    const first = await openDatabase(name, 1, (db) => db.createObjectStore("entries"));

    const second = await openDatabase(name, 2, (db) => db.createObjectStore("extra"));

    expect(second.version).toBe(2);
    expect([...second.objectStoreNames].sort()).toEqual(["entries", "extra"]);
    expect(() => first.transaction("entries")).toThrow();
    second.close();
    expect(await deleteOutcome(name)).toBe("deleted");
  });

  it("rejects an open that stays blocked and closes the connection if it succeeds later", async () => {
    const name = `idb-util-${crypto.randomUUID()}`;
    const seed = await openDatabase(name, 1, (db) => db.createObjectStore("entries"));
    seed.close();
    const blocker = await rawOpen(name, 1);
    const onBlocked = vi.fn();
    const close = vi.spyOn(IDBDatabase.prototype, "close");
    const lateCloses = () => close.mock.instances.filter((db) => db.name === name && db.version === 2).length;

    await expect(openDatabase(name, 2, () => {}, { blockedTimeoutMs: 100, onBlocked })).rejects.toThrow(
      /blocked by a connection on an older version/,
    );

    expect(onBlocked).toHaveBeenCalledTimes(1);
    expect(lateCloses()).toBe(0);

    blocker.close();

    await vi.waitFor(async () => expect(await dbVersion(name)).toBe(2));
    await vi.waitFor(() => expect(lateCloses()).toBe(1));
    close.mockRestore();
    expect(await deleteOutcome(name)).toBe("deleted");
  });

  it("keeps waiting once the upgrade has started, however long the upgrade takes", async () => {
    const request: {
      onupgradeneeded: (() => void) | null;
      onblocked: (() => void) | null;
      onsuccess: (() => void) | null;
      onerror: (() => void) | null;
      result: unknown;
    } = { onupgradeneeded: null, onblocked: null, onsuccess: null, onerror: null, result: null };
    const db = { close: vi.fn(), onversionchange: null };
    vi.stubGlobal("indexedDB", { open: () => request });

    try {
      const opening = openDatabase("slow-upgrade", 2, () => {}, { blockedTimeoutMs: 200 });

      request.onblocked!();
      await sleep(50);
      request.onupgradeneeded!();
      await sleep(200);
      request.result = db;
      request.onsuccess!();

      await expect(opening).resolves.toBe(db);
      expect(db.close).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects a delete that stays blocked and completes once the blocker is gone", async () => {
    const name = `idb-util-${crypto.randomUUID()}`;
    const seed = await openDatabase(name, 1, (db) => db.createObjectStore("entries"));
    seed.close();
    const blocker = await rawOpen(name, 1);

    await expect(deleteDatabase(name, { blockedTimeoutMs: 100 })).rejects.toThrow(
      /blocked by a connection on an older version/,
    );

    blocker.close();
    await expect(deleteDatabase(name)).resolves.toBeUndefined();
    expect(await dbVersion(name)).toBeUndefined();
  });
});

describe("idb stores after another connection upgraded the database", () => {
  it("IdbSessionStore refuses every write, keeps serving reads and says why", async () => {
    const key = `idb-util/session-${crypto.randomUUID()}`;
    const name = `spherse-sessions:${key}`;
    const { logger, messages } = recordingLogger();
    const store = await IdbSessionStore.open(key, "agent-1", logger);
    const sessionId = store.createSession("kept");

    const newer = await rawOpen(name, 2);

    expect(newer.version).toBe(2);
    newer.close();
    expect(() => store.createSession("late")).toThrow(/upgraded or deleted by another connection/);
    expect(() => store.updateSessionTitle(sessionId, "late")).toThrow(/upgraded or deleted by another connection/);
    expect(() => store.archiveSession(sessionId)).toThrow(/upgraded or deleted by another connection/);
    expect(() => store.appendEvents(sessionId, [event(0)], 1)).toThrow(/upgraded or deleted by another connection/);
    expect(() => store.migrateEvents("other", [event(0)], 1)).toThrow(/upgraded or deleted by another connection/);
    expect(store.getSession(sessionId)).toMatchObject({ id: sessionId, title: "kept", status: "active" });
    expect(store.listSessions()).toHaveLength(1);
    expect(messages).toContain("idb database was upgraded or deleted by another connection; writes are refused");
    store.close();
    expect(await deleteOutcome(name)).toBe("deleted");
  });

  it("IdbMemoryStore refuses database writes, keeps serving reads and still writes the core file", async () => {
    const key = `idb-util/memory-${crypto.randomUUID()}`;
    const name = `spherse-memory:${key}`;
    const { logger, messages } = recordingLogger();
    const store = await IdbMemoryStore.open(key, memoryFsPort, undefined, logger);
    const entry = store.save("a fact");

    const newer = await rawOpen(name, 2);

    expect(newer.version).toBe(2);
    newer.close();
    expect(() => store.save("late")).toThrow(/upgraded or deleted by another connection/);
    expect(() => store.update(entry.id, { content: "late" })).toThrow(/upgraded or deleted by another connection/);
    expect(() => store.deleteEntry(entry.id)).toThrow(/upgraded or deleted by another connection/);
    await expect(store.saveCore("core")).resolves.toBeUndefined();
    await expect(store.appendCore("more")).resolves.toBe("more");
    expect(store.list()).toEqual([expect.objectContaining({ id: entry.id, content: "a fact" })]);
    expect(messages).toContain("idb database was upgraded or deleted by another connection; writes are refused");
    store.close();
    expect(await deleteOutcome(name)).toBe("deleted");
  });
});
