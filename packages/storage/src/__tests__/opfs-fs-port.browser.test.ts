import { describe, expect, it } from "vitest";
import type { FsWatchEvent } from "../fs-port.js";
import { OpfsFsPort } from "../opfs/opfs-fs-port.js";
import { runFsPortContract } from "./fs-port-contracts.js";

function randomRoot(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

describe("OpfsFsPort", () => {
  runFsPortContract("OpfsFsPort", async () => {
    const port = await OpfsFsPort.open(randomRoot("fs-port-contract"), { lockRetryDelaysMs: [1, 2] });
    return {
      port,
      close: () => port.destroy(),
    };
  });

  it("opens nested root dir names and destroys only the leaf idempotently", async () => {
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const sibling = await OpfsFsPort.open(`fs-port-nested-${stamp}/sibling`);
    const leaf = await OpfsFsPort.open(`fs-port-nested-${stamp}/parent/leaf`);
    await leaf.writeFile("file.txt", "leaf");
    await sibling.writeFile("file.txt", "sibling");
    expect(await leaf.readFile("file.txt")).toBe("leaf");

    await leaf.destroy();
    await leaf.destroy();
    expect(await leaf.stat("file.txt")).toBeNull();

    const root = await navigator.storage.getDirectory();
    const base = await root.getDirectoryHandle(`fs-port-nested-${stamp}`);
    const parent = await base.getDirectoryHandle("parent");
    await expect(parent.removeEntry("leaf")).rejects.toThrow();
    expect(await sibling.readFile("file.txt")).toBe("sibling");
    await sibling.destroy();
    await root.removeEntry(`fs-port-nested-${stamp}`, { recursive: true });
  });

  it("treats destroy on empty root prefix as a safe no-op", async () => {
    const rootPort = await OpfsFsPort.open("");
    await expect(rootPort.destroy()).resolves.toBeUndefined();
  });

  it("normalizes backslash paths and rejects drive letters and empty file paths", async () => {
    const port = await OpfsFsPort.open(randomRoot("opfs-paths"));
    const events: FsWatchEvent[] = [];
    const close = port.watch("", (event) => events.push(event));
    try {
      await port.writeFile("notes\\sub\\a.md", "hello");
      expect(await port.readFile("notes/sub/a.md")).toBe("hello");
      expect(events).toEqual([
        { relPath: "notes", kind: "add" },
        { relPath: "notes/sub", kind: "add" },
        { relPath: "notes/sub/a.md", kind: "add" },
      ]);
      await expect(port.writeFile("C:relative.txt", "x")).rejects.toThrow(/absolute path/);
      await expect(port.writeFile("C:\\abs.txt", "x")).rejects.toThrow(/absolute path/);
      await expect(port.writeFile("", "x")).rejects.toThrow(/empty file path/);
      await expect(port.writeFile(".", "x")).rejects.toThrow(/empty file path/);
      await expect(port.rename("", "a.txt")).rejects.toThrow(/empty rename path/);
    } finally {
      close();
      await port.destroy();
    }
  });

  it("emits exact add events only for newly created directories in mkdirp and implicit parents", async () => {
    const port = await OpfsFsPort.open(randomRoot("opfs-mkdirp"));
    const events: FsWatchEvent[] = [];
    const close = port.watch("", (event) => events.push(event));
    try {
      await port.mkdirp("");
      await port.mkdirp(".");
      expect(events).toEqual([]);

      await port.mkdirp("a/b/c");
      expect(events).toEqual([
        { relPath: "a", kind: "add" },
        { relPath: "a/b", kind: "add" },
        { relPath: "a/b/c", kind: "add" },
      ]);

      events.length = 0;
      await port.mkdirp("a/b/c");
      expect(events).toEqual([]);

      await port.mkdirp("a/b/d");
      expect(events).toEqual([{ relPath: "a/b/d", kind: "add" }]);

      events.length = 0;
      await port.appendFile("fresh/log.jsonl", "line1\n");
      await port.appendFile("fresh/log.jsonl", "line2\n");
      expect(events).toEqual([
        { relPath: "fresh", kind: "add" },
        { relPath: "fresh/log.jsonl", kind: "add" },
        { relPath: "fresh/log.jsonl", kind: "change" },
      ]);

      events.length = 0;
      expect(await port.writeFileIfMissing("once/file.txt", "v1")).toBe(true);
      expect(await port.writeFileIfMissing("once/file.txt", "v2")).toBe(false);
      expect(events).toEqual([
        { relPath: "once", kind: "add" },
        { relPath: "once/file.txt", kind: "add" },
      ]);
    } finally {
      close();
      await port.destroy();
    }
  });

  it("converges directory rm, rename and copyTree to top-level events and guards self-nesting", async () => {
    const port = await OpfsFsPort.open(randomRoot("opfs-tree"));
    await port.writeFile("dirA/nested/f1.txt", "1");
    await port.writeFile("dirA/nested/f2.txt", "2");
    const events: FsWatchEvent[] = [];
    const close = port.watch("", (event) => events.push(event));
    try {
      await port.copyTree("dirA", "copies/dirCopy");
      expect(events).toEqual([
        { relPath: "copies", kind: "add" },
        { relPath: "copies/dirCopy", kind: "add" },
      ]);

      events.length = 0;
      await port.rename("dirA", "dirB");
      expect(events).toEqual([
        { relPath: "dirA", kind: "unlink" },
        { relPath: "dirB", kind: "add" },
      ]);

      events.length = 0;
      await port.rename("dirB", "dirB");
      expect(events).toEqual([]);
      expect(await port.readFile("dirB/nested/f1.txt")).toBe("1");

      await port.writeFile("target.json", '{"v":1}');
      await port.writeFile(".target.json.spdata.tmp", '{"v":2}');
      events.length = 0;
      await port.rename(".target.json.spdata.tmp", "target.json");
      expect(events).toEqual([
        { relPath: ".target.json.spdata.tmp", kind: "unlink" },
        { relPath: "target.json", kind: "change" },
      ]);

      events.length = 0;
      await port.rm("dirB", { recursive: true });
      expect(events).toEqual([{ relPath: "dirB", kind: "unlink" }]);

      await expect(port.rename("copies", "copies/inner")).rejects.toThrow(/into itself/);
      await expect(port.copyTree("copies", "copies/inner")).rejects.toThrow(/into itself/);
      await expect(port.copyTree("copies", "copies")).rejects.toThrow(/into itself/);
      await expect(port.copyTree("", "backup")).rejects.toThrow(/empty copyTree path/);
      await expect(port.copyTree("copies", "")).rejects.toThrow(/empty copyTree path/);
    } finally {
      close();
      await port.destroy();
    }
  });

  it("supports readFileSlice for full reads, inclusive byte ranges, skip, and missing paths", async () => {
    const port = await OpfsFsPort.open(randomRoot("opfs-slice"));
    try {
      await port.writeFile("sample.txt", "0123456789");
      const full = await port.readFileSlice("sample.txt");
      expect(full).not.toBeNull();
      expect(full!.size).toBe(10);
      expect(new TextDecoder().decode(full!.data!)).toBe("0123456789");

      const ranged = await port.readFileSlice("sample.txt", () => ({ start: 2, end: 5 }));
      expect(ranged!.size).toBe(10);
      expect(new TextDecoder().decode(ranged!.data!)).toBe("2345");

      const skipped = await port.readFileSlice("sample.txt", () => "skip");
      expect(skipped!.size).toBe(10);
      expect(skipped!.data).toBeNull();

      expect(await port.readFileSlice("missing.txt")).toBeNull();
      expect(await port.readFileSlice("")).toBeNull();

      await expect(
        port.readFileSlice("sample.txt", () => {
          throw new DOMException("selector boom", "NotReadableError");
        }),
      ).rejects.toThrow(/selector boom/);
    } finally {
      await port.destroy();
    }
  });

  it("keeps closing watchers after destroy safe without emitting spurious events", async () => {
    const port = await OpfsFsPort.open(randomRoot("opfs-destroy"));
    await port.writeFile("item.txt", "v1");
    const events: FsWatchEvent[] = [];
    const close = port.watch("", (event) => events.push(event));
    await port.destroy();
    expect(events).toEqual([]);
    expect(() => close()).not.toThrow();
  });

  it("aborts and removes newly created orphan files when writeBinaryFile fails mid-write", async () => {
    const port = await OpfsFsPort.open(randomRoot("opfs-abort"), { lockRetryDelaysMs: [1] });
    try {
      await port.writeBinaryFile("existing.bin", new Uint8Array([9, 8, 7]));

      const origCreateWritable = FileSystemFileHandle.prototype.createWritable;
      let abortCalls = 0;
      FileSystemFileHandle.prototype.createWritable = async function () {
        return {
          write: async () => {
            throw new DOMException("quota exceeded", "QuotaExceededError");
          },
          close: async () => {},
          abort: async () => {
            abortCalls += 1;
          },
        } as unknown as FileSystemWritableFileStream;
      };
      try {
        await expect(port.writeBinaryFile("fresh.bin", new Uint8Array([1, 2]))).rejects.toMatchObject({
          name: "QuotaExceededError",
        });
        await expect(port.writeBinaryFile("existing.bin", new Uint8Array([3, 4]))).rejects.toMatchObject({
          name: "QuotaExceededError",
        });
      } finally {
        FileSystemFileHandle.prototype.createWritable = origCreateWritable;
      }

      expect(abortCalls).toBe(2);
      expect(await port.stat("fresh.bin")).toBeNull();
      expect([...(await port.readBinaryFile("existing.bin"))]).toEqual([9, 8, 7]);

      const createWritableOrig = FileSystemFileHandle.prototype.createWritable;
      FileSystemFileHandle.prototype.createWritable = async function () {
        throw new DOMException("quota exceeded", "QuotaExceededError");
      };
      try {
        await expect(port.writeBinaryFile("create-fail.bin", new Uint8Array([5]))).rejects.toMatchObject({
          name: "QuotaExceededError",
        });
      } finally {
        FileSystemFileHandle.prototype.createWritable = createWritableOrig;
      }
      expect(await port.stat("create-fail.bin")).toBeNull();
    } finally {
      await port.destroy();
    }
  });

  it("writes full-buffer Uint8Array without copying and slices subarrays accurately", async () => {
    const port = await OpfsFsPort.open(randomRoot("opfs-zerocopy"));
    try {
      const observed: unknown[] = [];
      const origCreateWritable = FileSystemFileHandle.prototype.createWritable;
      FileSystemFileHandle.prototype.createWritable = async function (options) {
        const stream = await origCreateWritable.call(this, options);
        const origWrite = stream.write.bind(stream);
        stream.write = (async (chunk: FileSystemWriteChunkType) => {
          observed.push(chunk);
          return origWrite(chunk);
        }) as typeof stream.write;
        return stream;
      };
      const full = new Uint8Array([10, 20, 30, 40]);
      const slice = full.subarray(1, 3);
      try {
        await port.writeBinaryFile("full.bin", full);
        await port.writeBinaryFile("slice.bin", slice);
      } finally {
        FileSystemFileHandle.prototype.createWritable = origCreateWritable;
      }

      expect(observed[0]).toBe(full);
      expect(observed[1]).not.toBe(slice);
      expect([...(await port.readBinaryFile("full.bin"))]).toEqual([10, 20, 30, 40]);
      expect([...(await port.readBinaryFile("slice.bin"))]).toEqual([20, 30]);
    } finally {
      await port.destroy();
    }
  });

  it("aborts OPFS writable stream on write error so subsequent writes still succeed", async () => {
    const port = await OpfsFsPort.open(randomRoot("opfs-append-abort"));
    try {
      await port.writeFile("log.jsonl", "seed\n");
      const originalWrite = FileSystemWritableFileStream.prototype.write;
      let aborted = false;
      const originalAbort = FileSystemWritableFileStream.prototype.abort;
      FileSystemWritableFileStream.prototype.write = async function () {
        throw new Error("QuotaExceededError: simulated write failure");
      };
      FileSystemWritableFileStream.prototype.abort = async function (reason?: unknown) {
        aborted = true;
        return originalAbort.call(this, reason);
      };
      try {
        await expect(port.appendFile("log.jsonl", "bad\n")).rejects.toThrow(/QuotaExceededError/);
      } finally {
        FileSystemWritableFileStream.prototype.write = originalWrite;
        FileSystemWritableFileStream.prototype.abort = originalAbort;
      }
      expect(aborted).toBe(true);
      expect(await port.readFile("log.jsonl")).toBe("seed\n");
      await port.appendFile("log.jsonl", "recovered\n");
      expect(await port.readFile("log.jsonl")).toBe("seed\nrecovered\n");
    } finally {
      await port.destroy();
    }
  });
});
