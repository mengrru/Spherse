import { describe, expect, it } from "vitest";
import { flushOpfsJsonWrites, readOpfsJson, writeOpfsJson } from "../worker/opfs-json.js";

describe("opfs-json concurrency and Safari createSyncAccessHandle fallback", () => {
  it("serializes concurrent writeOpfsJson calls cleanly on the same file", async () => {
    const filename = `opfs-json-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`;
    try {
      await Promise.all(
        Array.from({ length: 12 }, (_, idx) => writeOpfsJson(filename, { version: idx })),
      );
      await flushOpfsJsonWrites();
      const value = await readOpfsJson<{ version: number }>(filename, { version: -1 });
      expect(value).toEqual({ version: 11 });
    } finally {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(filename).catch(() => {});
    }
  });

  it("writes and reads JSON via createSyncAccessHandle inside a DedicatedWorker when createWritable is unavailable", async () => {
    const filename = `opfs-json-safari-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`;
    const result = await new Promise<{ step: number }>((resolve, reject) => {
      const worker = new Worker(new URL("./opfs-json-worker.ts", import.meta.url), {
        type: "module",
      });
      worker.onerror = (err) => {
        worker.terminate();
        reject(new Error(err.message || "worker error"));
      };
      worker.onmessage = (ev: MessageEvent<{ ok: boolean; loaded?: { step: number }; error?: string }>) => {
        worker.terminate();
        if (ev.data.ok) resolve(ev.data.loaded!);
        else reject(new Error(ev.data.error ?? "worker failed"));
      };
      worker.postMessage({ filename });
    });
    expect(result).toEqual({ step: 3 });
  });

  it("retries createSyncAccessHandle locks and serializes cross-file ops inside a DedicatedWorker", async () => {
    const filename = `opfs-json-safari-fifo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`;
    const result = await new Promise<{
      maxActive: number;
      loadedA: { slot: string };
      loadedB: { slot: string };
    }>((resolve, reject) => {
      const worker = new Worker(new URL("./opfs-json-worker.ts", import.meta.url), {
        type: "module",
      });
      worker.onerror = (err) => {
        worker.terminate();
        reject(new Error(err.message || "worker error"));
      };
      worker.onmessage = (
        ev: MessageEvent<{
          ok: boolean;
          result?: { maxActive: number; loadedA: { slot: string }; loadedB: { slot: string } };
          error?: string;
        }>,
      ) => {
        worker.terminate();
        if (ev.data.ok) resolve(ev.data.result!);
        else reject(new Error(ev.data.error ?? "worker failed"));
      };
      worker.postMessage({ filename, mode: "retry-and-serialize" });
    });
    expect(result.maxActive).toBe(1);
    expect(result.loadedA).toEqual({ slot: "a2" });
    expect(result.loadedB).toEqual({ slot: "b1" });
  });

  it("retries transient OPFS lock errors on readOpfsJson and writeOpfsJson", async () => {
    const filename = `opfs-json-retry-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`;
    const proto = FileSystemFileHandle.prototype;
    const origGetFile = proto.getFile;
    const origCreateWritable = proto.createWritable;
    try {
      let writeFailures = 2;
      proto.createWritable = async function (options?: FileSystemCreateWritableOptions) {
        if (writeFailures > 0) {
          writeFailures -= 1;
          throw new DOMException("transient write lock", "NoModificationAllowedError");
        }
        return origCreateWritable.call(this, options);
      };
      await writeOpfsJson(filename, { ok: true });

      let readFailures = 2;
      proto.getFile = async function () {
        if (readFailures > 0) {
          readFailures -= 1;
          throw new DOMException("transient read lock", readFailures === 1 ? "NotReadableError" : "NoModificationAllowedError");
        }
        return origGetFile.call(this);
      };
      const value = await readOpfsJson<{ ok: boolean }>(filename, { ok: false });
      expect(value).toEqual({ ok: true });
    } finally {
      proto.getFile = origGetFile;
      proto.createWritable = origCreateWritable;
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(filename).catch(() => {});
    }
  });
});
