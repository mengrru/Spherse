import { ConflictError } from "../errors.js";
import { OpfsFsPort } from "../opfs/opfs-fs-port.js";

interface WorkerRequest {
  readonly id: number;
  readonly action: string;
  readonly rootName: string;
}

self.addEventListener("message", (ev: MessageEvent<WorkerRequest>) => {
  const { id, action, rootName } = ev.data;
  void (async () => {
    try {
      const result = await runAction(action, rootName);
      self.postMessage({ id, ok: true, result });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      self.postMessage({ id, ok: false, error: message });
    }
  })();
});

async function runAction(action: string, rootName: string): Promise<unknown> {
  const port = await OpfsFsPort.open(rootName, { lockRetryDelaysMs: [1, 2] });
  try {
    if (action === "append-uses-sync-handle") {
      const proto = FileSystemFileHandle.prototype as FileSystemFileHandle & {
        createSyncAccessHandle?: () => Promise<unknown>;
      };
      const origSync = proto.createSyncAccessHandle;
      const origWritable = proto.createWritable;
      let syncCalls = 0;
      let writableCalls = 0;
      proto.createSyncAccessHandle = async function () {
        syncCalls += 1;
        return origSync!.call(this);
      };
      proto.createWritable = async function (options?: FileSystemCreateWritableOptions) {
        writableCalls += 1;
        return origWritable.call(this, options);
      };
      try {
        await port.writeFile("doc.txt", "sync-written");
        for (let i = 0; i < 60; i += 1) {
          await port.appendFile("sessions/s1/00000000.jsonl", `{"seq":${i}}\n`);
        }
        await port.appendFile("sessions/s1/00000000.jsonl", "");
      } finally {
        proto.createSyncAccessHandle = origSync;
        proto.createWritable = origWritable;
      }
      const text = await port.readFile("sessions/s1/00000000.jsonl");
      const lines = text.trim().split("\n");
      const docText = await port.readFile("doc.txt");
      return {
        syncCalls,
        writableCalls,
        lineCount: lines.length,
        firstLine: lines[0],
        lastLine: lines[lines.length - 1],
        docText,
      };
    }

    if (action === "concurrent-ops-no-lock-error") {
      await port.writeFile("logs/a.jsonl", "seed\n");
      await port.writeFile("pair/left.txt", "left");
      await port.writeFile("pair/right.txt", "right");
      await port.writeFile("tree-src/one.txt", "1");
      await port.writeFile("tree-rm/temp.txt", "temp");
      const ops: Promise<unknown>[] = [];
      for (let i = 0; i < 20; i += 1) {
        ops.push(port.appendFile("logs/a.jsonl", `line-${i}\n`));
        ops.push(port.readFile("logs/a.jsonl"));
        ops.push(port.stat("logs/a.jsonl"));
        if (i % 5 === 0) {
          ops.push(port.copyFile("logs/a.jsonl", `copies/a-${i}.jsonl`));
        }
        if (i % 4 === 0) {
          ops.push(port.copyFile("pair/left.txt", "pair/right.txt"));
          ops.push(port.copyFile("pair/right.txt", "pair/left.txt"));
        }
      }
      ops.push(port.rename("tree-src", "tree-moved"));
      ops.push(port.rm("tree-rm", { recursive: true }));
      await Promise.all(ops);
      await port.rename("copies", "copies-moved");
      await port.rm("copies-moved", { recursive: true });
      const finalText = await port.readFile("logs/a.jsonl");
      return {
        lineCount: finalText.trim().split("\n").length,
        movedStat: await port.stat("copies-moved"),
        treeMovedContent: await port.readFile("tree-moved/one.txt"),
        treeRmStat: await port.stat("tree-rm"),
      };
    }

    if (action === "fifo-streaming-and-watcher-stress") {
      await port.writeFile("preview/panel.html", "<html><body>side panel</body></html>");
      await port.writeFile("notes/readme.md", "# Notes\n");
      const watcherPromises: Promise<void>[] = [];
      let watcherReads = 0;
      const closeWatch = port.watch("sessions", (event) => {
        if (event.relPath === "sessions/s1/00000000.jsonl") {
          watcherPromises.push(
            port.readFile(event.relPath).then(() => {
              watcherReads += 1;
            }),
          );
        }
      });
      const readLineCounts: number[] = [];
      let sliceBytesTotal = 0;
      let dirListings = 0;
      const tasks: Promise<unknown>[] = [];
      try {
        for (let i = 0; i < 30; i += 1) {
          tasks.push(port.appendFile("sessions/s1/00000000.jsonl", `{"seq":${i}}\n`));
          tasks.push(
            port.readFile("sessions/s1/00000000.jsonl").then((text) => {
              readLineCounts.push(text.trim().split("\n").length);
            }),
          );
          tasks.push(
            port.readFileSlice("preview/panel.html").then((slice) => {
              if (slice?.data) sliceBytesTotal += slice.data.byteLength;
            }),
          );
          tasks.push(
            port.readdir("notes").then(() => {
              dirListings += 1;
            }),
          );
        }
        await Promise.all(tasks);
        await Promise.all(watcherPromises);
      } finally {
        closeWatch();
      }
      let monotonicReads = readLineCounts.length === 30;
      for (let i = 1; i < readLineCounts.length; i += 1) {
        if (readLineCounts[i] < readLineCounts[i - 1]) {
          monotonicReads = false;
          break;
        }
      }
      const finalLines = (await port.readFile("sessions/s1/00000000.jsonl")).trim().split("\n");
      return {
        lineCount: finalLines.length,
        monotonicReads,
        watcherReads,
        sliceBytesTotal,
        dirListings,
      };
    }

    if (action === "transient-retry-and-stale-root") {
      const proto = FileSystemFileHandle.prototype as FileSystemFileHandle & {
        createSyncAccessHandle?: () => Promise<{
          getSize(): number;
          truncate(size: number): void;
          write(buf: BufferSource, opts?: { at?: number }): number;
          flush(): void;
          close(): void;
        }>;
      };
      const origSync = proto.createSyncAccessHandle!;
      const origGetFile = proto.getFile;
      let writeAttempts = 0;
      let readAttempts = 0;
      proto.createSyncAccessHandle = async function () {
        writeAttempts += 1;
        if (writeAttempts < 3) {
          throw new DOMException("transient write lock", "NoModificationAllowedError");
        }
        return origSync.call(this);
      };
      try {
        await port.writeFile("retry.txt", "retried-ok");
      } finally {
        proto.createSyncAccessHandle = origSync;
      }

      proto.getFile = async function () {
        readAttempts += 1;
        if (readAttempts < 3) {
          throw new DOMException("transient read lock", "NotReadableError");
        }
        return origGetFile.call(this);
      };
      try {
        const val = await port.readFile("retry.txt");
        if (val !== "retried-ok") throw new Error(`unexpected read value: ${val}`);
      } finally {
        proto.getFile = origGetFile;
      }

      const storageProto = Object.getPrototypeOf(navigator.storage) as StorageManager;
      const origGetDirectory = storageProto.getDirectory;
      let getDirectoryCalls = 0;
      let shouldStale = false;
      storageProto.getDirectory = async function () {
        getDirectoryCalls += 1;
        const real = await origGetDirectory.call(this);
        if (getDirectoryCalls === 1) {
          const origGetDir = real.getDirectoryHandle.bind(real);
          return new Proxy(real, {
            get(target, prop, receiver) {
              if (prop === "getDirectoryHandle") {
                return async (name: string, opts?: FileSystemGetDirectoryOptions) => {
                  if (shouldStale) {
                    shouldStale = false;
                    throw new DOMException("stale handle", "InvalidStateError");
                  }
                  return origGetDir(name, opts);
                };
              }
              const v = Reflect.get(target, prop, receiver);
              return typeof v === "function" ? v.bind(target) : v;
            },
          });
        }
        return real;
      };
      try {
        await port.stat("retry.txt");
        shouldStale = true;
        await port.writeFile("stale.txt", "after-stale-root");
        const recoveredText = await port.readFile("stale.txt");

        await port.writeFile("no-replay.jsonl", "seed\n");
        let midAppendCalls = 0;
        proto.createSyncAccessHandle = async function () {
          const real = await origSync.call(this);
          return {
            getSize: () => real.getSize(),
            truncate: (size: number) => real.truncate(size),
            write: (buf: BufferSource, opts?: { at?: number }) => {
              midAppendCalls += 1;
              real.write(buf, opts);
              throw new DOMException("disk io unknown", "UnknownError");
            },
            flush: () => real.flush(),
            close: () => real.close(),
          };
        };
        let midAppendFailed = false;
        try {
          await port.appendFile("no-replay.jsonl", "once\n");
        } catch (err) {
          midAppendFailed = (err as { name?: string })?.name === "UnknownError";
        } finally {
          proto.createSyncAccessHandle = origSync;
        }
        return {
          writeAttempts,
          readAttempts,
          recoveredText,
          getDirectoryCalls,
          midAppendCalls,
          midAppendFailed,
        };
      } finally {
        storageProto.getDirectory = origGetDirectory;
      }
    }

    if (action === "append-rollback-on-error") {
      await port.writeFile("rollback.jsonl", "keep\n");
      const proto = FileSystemFileHandle.prototype as FileSystemFileHandle & {
        createSyncAccessHandle?: () => Promise<{
          getSize(): number;
          truncate(size: number): void;
          write(buf: BufferSource, opts?: { at?: number }): number;
          flush(): void;
          close(): void;
        }>;
      };
      const origSync = proto.createSyncAccessHandle!;
      let closeCount = 0;
      proto.createSyncAccessHandle = async function () {
        const real = await origSync.call(this);
        let calls = 0;
        return {
          getSize: () => real.getSize(),
          truncate: (size: number) => real.truncate(size),
          write: (buf: BufferSource, opts?: { at?: number }) => {
            calls += 1;
            const bytes = new Uint8Array(
              buf instanceof ArrayBuffer ? buf : buf.buffer,
              buf instanceof ArrayBuffer ? 0 : buf.byteOffset,
              buf.byteLength,
            );
            if (calls === 1 && bytes.byteLength > 2) {
              real.write(bytes.subarray(0, 2), opts);
              return 2;
            }
            throw new Error("Simulated mid-append failure");
          },
          flush: () => real.flush(),
          close: () => {
            closeCount += 1;
            real.close();
          },
        };
      };
      let errorMessage = "";
      try {
        await port.appendFile("rollback.jsonl", "partial-write-payload\n");
      } catch (err) {
        errorMessage = err instanceof Error ? err.message : String(err);
      } finally {
        proto.createSyncAccessHandle = origSync;
      }
      const after = await port.readFile("rollback.jsonl");
      await port.appendFile("rollback.jsonl", "next\n");
      const recovered = await port.readFile("rollback.jsonl");
      return { errorMessage, closeCount, after, recovered };
    }

    if (action === "safari-fallback-without-createWritable") {
      const proto = FileSystemFileHandle.prototype as unknown as {
        createWritable?: FileSystemFileHandle["createWritable"];
        createSyncAccessHandle?: () => Promise<{
          getSize(): number;
          truncate(size: number): void;
          write(buf: BufferSource, opts?: { at?: number }): number;
          flush(): void;
          close(): void;
        }>;
      };
      const origWritable = proto.createWritable;
      const origSync = proto.createSyncAccessHandle!;
      proto.createWritable = undefined;
      try {
        await port.writeFile("safari.txt", "hello safari");
        await port.writeBinaryFile("safari.bin", new Uint8Array([7, 8, 9]));
        const text = await port.readFile("safari.txt");
        const bin = Array.from(await port.readBinaryFile("safari.bin"));

        proto.createSyncAccessHandle = async function () {
          const real = await origSync.call(this);
          return {
            getSize: () => real.getSize(),
            truncate: (size: number) => real.truncate(size),
            write: () => {
              throw new DOMException("quota exceeded", "QuotaExceededError");
            },
            flush: () => real.flush(),
            close: () => real.close(),
          };
        };
        let orphanErrorName = "";
        try {
          await port.writeBinaryFile("orphan.bin", new Uint8Array([1, 2, 3]));
        } catch (err) {
          orphanErrorName = (err as { name?: string })?.name ?? "";
        } finally {
          proto.createSyncAccessHandle = origSync;
        }
        const orphanStat = await port.stat("orphan.bin");
        return { text, bin, orphanErrorName, orphanStat };
      } finally {
        proto.createWritable = origWritable;
      }
    }

    if (action === "append-expected-size-cas") {
      await port.writeFile("cas.jsonl", "line0\n");
      const sizeAfter0 = (await port.stat("cas.jsonl"))!.size;
      await port.appendFile("cas.jsonl", "line1\n", { expectedSize: sizeAfter0 });
      const sizeAfter1 = (await port.stat("cas.jsonl"))!.size;

      let staleConflict = false;
      try {
        await port.appendFile("cas.jsonl", "stale\n", { expectedSize: sizeAfter0 });
      } catch (err) {
        staleConflict = err instanceof ConflictError;
      }

      let missingConflict = false;
      try {
        await port.appendFile("missing-dir/never.jsonl", "nope\n", { expectedSize: 10 });
      } catch (err) {
        missingConflict = err instanceof ConflictError;
      }
      const phantomStat = await port.stat("missing-dir/never.jsonl");
      const phantomDirStat = await port.stat("missing-dir");

      await port.appendFile("cas.jsonl", "", { expectedSize: sizeAfter1 });
      const content = await port.readFile("cas.jsonl");

      const port2 = await OpfsFsPort.open(rootName, { lockRetryDelaysMs: [1, 2] });
      const [createdA, createdB] = await Promise.all([
        port.writeFileIfMissing("chunk0.jsonl", '{"seq":0,"w":"a"}\n'),
        port2.writeFileIfMissing("chunk0.jsonl", '{"seq":0,"w":"b"}\n'),
      ]);
      const chunk0Content = await port.readFile("chunk0.jsonl");

      const proto = FileSystemFileHandle.prototype as FileSystemFileHandle & {
        createSyncAccessHandle?: () => Promise<unknown>;
      };
      const origSync = proto.createSyncAccessHandle!;
      let lockErrorMappedToConflict = false;
      let lockErrorWriteIfMissingFalse = true;
      proto.createSyncAccessHandle = async function () {
        throw new DOMException("locked by peer worker", "NoModificationAllowedError");
      };
      try {
        try {
          await port.appendFile("cas.jsonl", "blocked\n", { expectedSize: sizeAfter1 });
        } catch (err) {
          lockErrorMappedToConflict = err instanceof ConflictError;
        }
        lockErrorWriteIfMissingFalse = await port.writeFileIfMissing("locked-new.jsonl", '{"seq":0}\n');
      } finally {
        proto.createSyncAccessHandle = origSync;
      }

      return {
        staleConflict,
        missingConflict,
        phantomStat,
        phantomDirStat,
        content,
        createdTrueCount: [createdA, createdB].filter(Boolean).length,
        chunk0Content,
        lockErrorMappedToConflict,
        lockErrorWriteIfMissingFalse,
      };
    }

    throw new Error(`Unknown worker action: ${action}`);
  } finally {
    await port.destroy();
  }
}
