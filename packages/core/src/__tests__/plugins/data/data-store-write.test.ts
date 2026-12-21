import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDataStore } from "../../../plugins/data/data-store.js";
import { NodeFsPort } from "../../../node/node-fs-port.js";
import { FileWriteMutex } from "../../../utils/file-write-mutex.js";
import { createSilentLogger } from "../../../logger.js";
import {
  DataFileCorruptedError,
  ForbiddenKeyError,
  VersionConflictError,
  type DataChangeEvent,
} from "../../../plugins/data/types.js";

let dir: string;
let store: ReturnType<typeof createDataStore>;
let mutex: FileWriteMutex;
const events: DataChangeEvent[] = [];

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "spdata-"));
  mutex = new FileWriteMutex();
  store = createDataStore({ projectRoot: dir, fsPort: new NodeFsPort(dir), fileWriteMutex: mutex, logger: createSilentLogger() });
  events.length = 0;
  store.onChange((e) => events.push(e));
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const FILE = "game.data.json";
const abs = (f: string) => path.join(dir, f);

describe("DataStore canonical paths", () => {
  it("resolves backslash and absolute spellings to one canonical file, event name and lock key", async () => {
    const first = await store.rawSet("notes\\game.data.json", "a", 1);
    expect(JSON.parse(await fs.readFile(abs("notes/game.data.json"), "utf8"))).toEqual({ a: 1 });
    expect(events.at(-1)).toMatchObject({ file: "notes/game.data.json", origin: "sdk" });

    let release!: () => void;
    const holding = mutex.run("notes/game.data.json", () => new Promise<void>((resolve) => (release = resolve)));
    let settled = false;
    const pending = store.rawSet(abs("notes/game.data.json"), "b", 2).then((result) => {
      settled = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(settled).toBe(false);

    release();
    await holding;
    const second = await pending;
    expect(second.version).not.toBe(first.version);
    expect(JSON.parse(await fs.readFile(abs("notes/game.data.json"), "utf8"))).toEqual({ a: 1, b: 2 });
  });

  it("reads absolute and backslash spellings of the same file", async () => {
    await store.rawSet("notes/board.data.json", "a", 1);

    expect(await store.read(abs("notes/board.data.json"), { key: "a" })).toMatchObject({ value: 1 });
    expect((await store.outline("notes\\board.data.json")).file).toBe("notes/board.data.json");
    expect(events).toMatchObject([{ file: "notes/board.data.json", origin: "sdk" }]);
  });

  it("still rejects .spherse paths and escaping paths in every spelling", async () => {
    await expect(store.rawSet(abs(".spherse/x.data.json"), "a", 1)).rejects.toThrow(/\.spherse/);
    await expect(store.rawSet("notes\\..\\.spherse\\x.data.json", "a", 1)).rejects.toThrow(/\.spherse/);
    await expect(store.rawSet("notes\\..\\..\\outside.data.json", "a", 1)).rejects.toThrow();
    await expect(store.read("/etc/outside.data.json", { key: "a" })).rejects.toThrow();
  });
});

describe("DataStore rawSet/rawDelete", () => {
  it("creates file atomically and emits sdk-origin event", async () => {
    const r = await store.rawSet(FILE, "score", 42);
    expect(r.version).toMatch(/^[0-9a-f]{64}$/);
    const onDisk = JSON.parse(await fs.readFile(abs(FILE), "utf8"));
    expect(onDisk).toEqual({ score: 42 });
    expect(events).toEqual([{ file: FILE, version: r.version, origin: "sdk" }]);
    expect(await fs.readdir(dir)).not.toContain(".game.data.json.spdata.tmp");
  });

  it("no-op write returns same version and emits no event", async () => {
    const r1 = await store.rawSet(FILE, "score", 1);
    events.length = 0;
    const r2 = await store.rawSet(FILE, "score", 1);
    expect(r2.version).toBe(r1.version);
    expect(events).toEqual([]);
  });

  it("rejects $-prefixed keys", async () => {
    await expect(store.rawSet(FILE, "$manifest", {})).rejects.toThrow(ForbiddenKeyError);
  });

  it("ifVersion optimistic lock: match and conflict", async () => {
    const r1 = await store.rawSet(FILE, "a", 1);
    const ok = await store.rawSet(FILE, "b", 2, { ifVersion: r1.version });
    expect(ok.version).not.toBe(r1.version);
    await expect(store.rawSet(FILE, "c", 3, { ifVersion: r1.version })).rejects.toThrow(VersionConflictError);
  });

  it("delete is idempotent for missing keys", async () => {
    await store.rawSet(FILE, "a", 1);
    const r = await store.rawDelete(FILE, "nope");
    expect(r.version).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.parse(await fs.readFile(abs(FILE), "utf8"))).toEqual({ a: 1 });
    await store.rawDelete(FILE, "a");
    expect(JSON.parse(await fs.readFile(abs(FILE), "utf8"))).toEqual({});
  });

  it("rejects non-.data.json files and .spherse paths", async () => {
    await expect(store.rawSet("game.json", "a", 1)).rejects.toThrow(/must end with/);
    await expect(store.rawSet(".spherse/x.data.json", "a", 1)).rejects.toThrow(/\.spherse/);
    await expect(store.rawSet(".Spherse/x.data.json", "a", 1)).rejects.toThrow(/\.spherse/);
    await expect(store.rawSet("./.SPHERSE/x.data.json", "a", 1)).rejects.toThrow(/\.spherse/);
    await expect(store.rawSet("../outside.data.json", "a", 1)).rejects.toThrow();
  });

  it("reports corrupted files instead of resetting", async () => {
    await fs.writeFile(abs(FILE), "{broken json");
    await expect(store.rawSet(FILE, "a", 1)).rejects.toThrow(DataFileCorruptedError);
  });

  it("rethrows non-ENOENT read errors instead of treating as new file", async () => {
    await store.rawSet(FILE, "a", 1);
    await fs.chmod(abs(FILE), 0o000);
    try {
      await expect(store.rawSet(FILE, "b", 2)).rejects.toThrow(/EACCES/);
    } finally {
      await fs.chmod(abs(FILE), 0o644);
    }
    const doc = JSON.parse(await fs.readFile(abs(FILE), "utf8"));
    expect(doc).toEqual({ a: 1 });
  });

  it("ifVersion conflict also applies when the file is missing", async () => {
    const stale = "0".repeat(64);
    await expect(store.rawSet("brand-new.data.json", "a", 1, { ifVersion: stale })).rejects.toThrow(VersionConflictError);
  });

  it("change handlers may write the same file without deadlock (events emitted after lock release)", async () => {
    await store.rawSet(FILE, "a", 1);
    let reentrations = 0;
    const off = store.onChange(async (e) => {
      if (e.origin === "sdk" && reentrations === 0) {
        reentrations++;
        await store.rawSet(FILE, "notified", true);
      }
    });
    try {
      await store.rawSet(FILE, "b", 2);
      expect(reentrations).toBe(1);
      let doc: Record<string, unknown> = {};
      for (let i = 0; i < 50; i++) {
        doc = JSON.parse(await fs.readFile(abs(FILE), "utf8"));
        if (doc.notified === true) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(doc).toEqual({ a: 1, b: 2, notified: true });
    } finally {
      off();
    }
  });

  it("tmp file leftover is cleaned up by next write", async () => {
    await fs.writeFile(abs(".game.data.json.spdata.tmp"), "garbage");
    await store.rawSet(FILE, "a", 1);
    expect(await fs.readdir(dir)).not.toContain(".game.data.json.spdata.tmp");
  });

  it("writes directly without tmp+rename when fsPort.capabilities.atomicRename is false", async () => {
    const nodePort = new NodeFsPort(dir);
    const calls: string[] = [];
    const directPort = {
      ...nodePort,
      capabilities: { atomicRename: false, watch: false },
      readFile: (p: string) => nodePort.readFile(p),
      readBinaryFile: (p: string) => nodePort.readBinaryFile(p),
      writeFile: (p: string, c: string) => nodePort.writeFile(p, c),
      writeBinaryFile: async (p: string, data: Uint8Array) => {
        calls.push(`writeBinaryFile:${p}`);
        return nodePort.writeBinaryFile(p, data);
      },
      writeFileIfMissing: (p: string, c: string) => nodePort.writeFileIfMissing(p, c),
      appendFile: (p: string, c: string, opts?: { expectedSize?: number }) => nodePort.appendFile(p, c, opts),
      mkdirp: (p: string) => nodePort.mkdirp(p),
      readdir: (p: string) => nodePort.readdir(p),
      stat: (p: string) => nodePort.stat(p),
      unlink: (p: string) => nodePort.unlink(p),
      rm: (p: string, opts: { recursive: boolean }) => nodePort.rm(p, opts),
      rename: async (from: string, to: string) => {
        calls.push(`rename:${from}->${to}`);
        return nodePort.rename(from, to);
      },
      copyFile: (from: string, to: string) => nodePort.copyFile(from, to),
      copyTree: (from: string, to: string) => nodePort.copyTree(from, to),
    };
    const directStore = createDataStore({
      projectRoot: dir,
      fsPort: directPort,
      fileWriteMutex: new FileWriteMutex(),
      logger: createSilentLogger(),
    });
    const res = await directStore.rawSet("direct.data.json", "hp", 100);
    expect(res.version).toMatch(/^[0-9a-f]{64}$/);
    expect(calls).toEqual(["writeBinaryFile:direct.data.json"]);
    expect(JSON.parse(await fs.readFile(abs("direct.data.json"), "utf8"))).toEqual({ hp: 100 });
  });
});

describe("DataStore concurrency", () => {
  it("50 parallel writes on distinct keys lose nothing", async () => {
    await store.rawSet(FILE, "count", 0);
    events.length = 0;
    const parallelSets = Array.from({ length: 50 }, (_, i) => store.rawSet(FILE, `k${i}`, i));
    await Promise.all(parallelSets);
    const doc = JSON.parse(await fs.readFile(abs(FILE), "utf8"));
    for (let i = 0; i < 50; i++) expect(doc[`k${i}`]).toBe(i);
    expect(events.length).toBe(50);
  });

  it("shares the mutex, keyed by the project-relative POSIX path, with other writers of the same file", async () => {
    await store.rawSet(FILE, "a", 1);
    const order: string[] = [];
    await Promise.all([
      mutex.run(FILE, async () => {
        order.push("op-start");
        await new Promise((r) => setTimeout(r, 20));
        order.push("op-end");
      }),
      (async () => {
        await new Promise((r) => setTimeout(r, 5));
        await store.rawSet(FILE, "b", 2);
        order.push("store-write");
      })(),
    ]);
    expect(order.indexOf("store-write")).toBeGreaterThan(order.indexOf("op-end"));
  });

  it("does not serialize writers of a different file under the same mutex", async () => {
    await store.rawSet(FILE, "a", 1);
    await store.rawSet("other.data.json", "a", 1);
    const order: string[] = [];
    let entered!: () => void;
    let release!: () => void;
    const enteredPromise = new Promise<void>((r) => {
      entered = r;
    });
    const releasePromise = new Promise<void>((r) => {
      release = r;
    });
    const holdLock = mutex.run(FILE, async () => {
      entered();
      await releasePromise;
      order.push("op-end");
    });
    await enteredPromise;
    await store.rawSet("other.data.json", "b", 2);
    order.push("store-write");
    release();
    await holdLock;
    expect(order).toEqual(["store-write", "op-end"]);
  });

  it("normalizes the lock key and the reported file so nested spellings of one file serialize together", async () => {
    await store.rawSet("nested/board.data.json", "a", 1);
    const order: string[] = [];
    await Promise.all([
      mutex.run("nested/board.data.json", async () => {
        await new Promise((r) => setTimeout(r, 20));
        order.push("op-end");
      }),
      (async () => {
        await new Promise((r) => setTimeout(r, 5));
        await store.rawSet("./nested/board.data.json", "b", 2);
        order.push("store-write");
      })(),
    ]);
    expect(order).toEqual(["op-end", "store-write"]);
    expect((await store.outline("nested/board.data.json")).file).toBe("nested/board.data.json");
  });
});
