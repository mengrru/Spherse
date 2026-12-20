import { ConflictError } from "../../errors.js";
import { OpfsFsPort } from "../../store/opfs-fs-port.js";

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
  const port = await OpfsFsPort.open(rootName);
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
      return {
        syncCalls,
        writableCalls,
        lineCount: lines.length,
        firstLine: lines[0],
        lastLine: lines[lines.length - 1],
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
            const bytes = new Uint8Array(buf instanceof ArrayBuffer ? buf : buf.buffer, buf instanceof ArrayBuffer ? 0 : buf.byteOffset, buf.byteLength);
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

      const port2 = await OpfsFsPort.open(rootName);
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

    if (action === "serialize-cross-path-ops") {
      await port.writeFile("dir/a.txt", "a");
      await port.writeFile("dir/b.txt", "b");
      await port.writeFile("sessions/s1/00000000.jsonl", "line0\n");

      const fileProto = FileSystemFileHandle.prototype as FileSystemFileHandle & {
        createSyncAccessHandle?: () => Promise<unknown>;
        createWritable: FileSystemFileHandle["createWritable"];
        getFile: FileSystemFileHandle["getFile"];
      };
      const dirProto = FileSystemDirectoryHandle.prototype;
      const origSync = fileProto.createSyncAccessHandle!;
      const origWritable = fileProto.createWritable;
      const origGetFile = fileProto.getFile;
      const origValues = dirProto.values;
      let active = 0;
      let maxActive = 0;
      let trackedCount = 0;

      const track = async <T>(fn: () => Promise<T>): Promise<T> => {
        trackedCount += 1;
        active += 1;
        if (active > maxActive) maxActive = active;
        try {
          await new Promise((r) => setTimeout(r, 5));
          return await fn();
        } finally {
          active -= 1;
        }
      };

      fileProto.createSyncAccessHandle = function () {
        return track(() => origSync.call(this));
      };
      fileProto.createWritable = function (options?: FileSystemCreateWritableOptions) {
        return track(() => origWritable.call(this, options));
      };
      fileProto.getFile = function () {
        return track(() => origGetFile.call(this));
      };
      dirProto.values = function () {
        const inner = origValues.call(this);
        return (async function* (): FileSystemDirectoryHandleAsyncIterator<FileSystemHandle> {
          trackedCount += 1;
          active += 1;
          if (active > maxActive) maxActive = active;
          try {
            await new Promise((r) => setTimeout(r, 5));
            for await (const entry of inner) {
              yield entry;
            }
          } finally {
            active -= 1;
          }
          return undefined;
        })();
      };

      try {
        await Promise.all([
          port.appendFile("sessions/s1/00000000.jsonl", "line1\n"),
          port.readFile("dir/a.txt"),
          port.stat("dir/b.txt"),
          port.readdir("dir"),
          port.writeFile("dir/c.txt", "c"),
        ]);
      } finally {
        fileProto.createSyncAccessHandle = origSync;
        fileProto.createWritable = origWritable;
        fileProto.getFile = origGetFile;
        dirProto.values = origValues;
      }

      return {
        maxActive,
        trackedCount,
        a: await port.readFile("dir/a.txt"),
        c: await port.readFile("dir/c.txt"),
        log: await port.readFile("sessions/s1/00000000.jsonl"),
      };
    }

    if (action === "transient-lock-retry") {
      const fastPort = await OpfsFsPort.open(`${rootName}-retry`, {
        lockRetryDelaysMs: [1, 1, 1],
      });
      const fileProto = FileSystemFileHandle.prototype as unknown as {
        createWritable?: FileSystemFileHandle["createWritable"];
        createSyncAccessHandle?: () => Promise<unknown>;
        getFile: FileSystemFileHandle["getFile"];
      };
      const dirProto = FileSystemDirectoryHandle.prototype;
      const origWritable = fileProto.createWritable;
      const origSync = fileProto.createSyncAccessHandle!;
      const origGetFile = fileProto.getFile;
      const origRemoveEntry = dirProto.removeEntry;

      fileProto.createWritable = undefined;
      try {
        await fastPort.writeFile("note.txt", "v1");
        await fastPort.writeFile("log.jsonl", "l0\n");
        await fastPort.writeFile("temp.txt", "bye");
        const size0 = (await fastPort.stat("log.jsonl"))!.size;

        let syncFailures = 2;
        fileProto.createSyncAccessHandle = async function () {
          if (syncFailures > 0) {
            syncFailures -= 1;
            throw new DOMException("transient lock", "NoModificationAllowedError");
          }
          return origSync.call(this);
        };
        await fastPort.writeFile("note.txt", "v2");

        syncFailures = 2;
        await fastPort.appendFile("log.jsonl", "l1\n", { expectedSize: size0 });

        let readFailures = 2;
        fileProto.getFile = async function () {
          if (readFailures > 0) {
            readFailures -= 1;
            throw new DOMException("transient unreadable", readFailures === 1 ? "NotReadableError" : "NoModificationAllowedError");
          }
          return origGetFile.call(this);
        };
        const readText = await fastPort.readFile("note.txt");
        readFailures = 1;
        const statAfter = await fastPort.stat("note.txt");

        let removeFailures = 2;
        dirProto.removeEntry = async function (name: string, options?: FileSystemRemoveOptions) {
          if (removeFailures > 0) {
            removeFailures -= 1;
            throw new DOMException("transient unlink lock", "NoModificationAllowedError");
          }
          return origRemoveEntry.call(this, name, options);
        };
        await fastPort.unlink("temp.txt");

        return {
          readText,
          statSize: statAfter?.size ?? -1,
          logText: await fastPort.readFile("log.jsonl"),
          tempStat: await fastPort.stat("temp.txt"),
        };
      } finally {
        fileProto.createWritable = origWritable;
        fileProto.createSyncAccessHandle = origSync;
        fileProto.getFile = origGetFile;
        dirProto.removeEntry = origRemoveEntry;
        await fastPort.destroy();
      }
    }

    if (action === "timeout-recovery-and-abort-guards") {
      const timedPort = await OpfsFsPort.open(`${rootName}-timeout`, {
        opTimeoutMs: 40,
        lockRetryDelaysMs: [1],
      });
      const fileProto = FileSystemFileHandle.prototype as unknown as {
        createWritable?: FileSystemFileHandle["createWritable"];
        createSyncAccessHandle?: () => Promise<{
          getSize(): number;
          truncate(size: number): void;
          write(buf: BufferSource, opts?: { at?: number }): number;
          flush(): void;
          close(): void;
        }>;
      };
      const origWritable = fileProto.createWritable;
      const origSync = fileProto.createSyncAccessHandle!;
      const events: Array<{ relPath: string; kind: string }> = [];
      const stopWatch = timedPort.watch("", (ev) => events.push(ev));

      fileProto.createWritable = undefined;
      try {
        let releaseStuck!: () => void;
        const stuckGate = new Promise<void>((r) => {
          releaseStuck = r;
        });
        let lateClosed = false;
        let stuckOnce = true;

        fileProto.createSyncAccessHandle = async function () {
          if (stuckOnce) {
            stuckOnce = false;
            await stuckGate;
            const real = await origSync.call(this);
            return {
              getSize: () => real.getSize(),
              truncate: (size: number) => real.truncate(size),
              write: (buf: BufferSource, opts?: { at?: number }) => real.write(buf, opts),
              flush: () => real.flush(),
              close: () => {
                lateClosed = true;
                real.close();
              },
            };
          }
          return origSync.call(this);
        };

        const timedOutPromise = timedPort.writeBinaryFile("race.bin", new Uint8Array([1, 1, 1]));
        const queuedRecoveryPromise = timedPort.writeBinaryFile("race.bin", new Uint8Array([9, 9, 9]));

        let timeoutErrName = "";
        try {
          await timedOutPromise;
        } catch (err) {
          timeoutErrName = (err as { name?: string })?.name ?? "";
        }

        await queuedRecoveryPromise;
        const eventsAfterRecovery = [...events];

        releaseStuck();
        await new Promise((r) => setTimeout(r, 30));

        const finalBytes = Array.from(await timedPort.readBinaryFile("race.bin"));
        return {
          timeoutErrName,
          lateClosed,
          finalBytes,
          eventsAfterRecoveryCount: eventsAfterRecovery.length,
          eventsAfterLateResolveCount: events.length,
        };
      } finally {
        stopWatch();
        fileProto.createWritable = origWritable;
        fileProto.createSyncAccessHandle = origSync;
        await timedPort.destroy();
      }
    }

    if (action === "timeout-slot-refresh-rename-and-copy-touch") {
      const storage = navigator.storage;
      const origGetDirectory = storage.getDirectory.bind(storage);
      let getDirectoryCalls = 0;
      storage.getDirectory = () => {
        getDirectoryCalls += 1;
        return origGetDirectory();
      };

      const timedPort = await OpfsFsPort.open(`${rootName}-advanced`, {
        opTimeoutMs: 70,
        lockRetryDelaysMs: [],
      });
      const fileProto = FileSystemFileHandle.prototype as unknown as {
        createWritable?: FileSystemFileHandle["createWritable"];
        createSyncAccessHandle?: () => Promise<{
          getSize(): number;
          truncate(size: number): void;
          write(buf: BufferSource, opts?: { at?: number }): number;
          flush(): void;
          close(): void;
        }>;
        getFile: FileSystemFileHandle["getFile"];
      };
      const origWritable = fileProto.createWritable;
      const origSync = fileProto.createSyncAccessHandle!;
      const origGetFile = fileProto.getFile;
      fileProto.createWritable = undefined;

      try {
        let syncDelayMs = 45;
        fileProto.createSyncAccessHandle = async function () {
          if (syncDelayMs > 0) {
            await new Promise((r) => setTimeout(r, syncDelayMs));
          }
          return origSync.call(this);
        };
        await Promise.all([
          timedPort.writeFile("queued/one.txt", "one"),
          timedPort.writeFile("queued/two.txt", "two"),
        ]);
        const queuedBothSucceeded =
          (await timedPort.readFile("queued/one.txt")) === "one" &&
          (await timedPort.readFile("queued/two.txt")) === "two";

        syncDelayMs = 0;
        await timedPort.writeFile("large/f1.txt", "1");
        await timedPort.writeFile("large/f2.txt", "2");
        await timedPort.writeFile("large/f3.txt", "3");
        await timedPort.writeFile("large/f4.txt", "4");

        syncDelayMs = 30;
        await timedPort.copyTree("large", "large-copy");
        syncDelayMs = 0;
        const copyTouchSucceeded = (await timedPort.readFile("large-copy/f4.txt")) === "4";

        const callsBeforeInvalidState = getDirectoryCalls;
        let failInvalidOnce = true;
        fileProto.getFile = async function () {
          if (failInvalidOnce) {
            failInvalidOnce = false;
            throw new DOMException("stale handle", "InvalidStateError");
          }
          return origGetFile.call(this);
        };
        let invalidStateErrName = "";
        try {
          await timedPort.readFile("queued/one.txt");
        } catch (err) {
          invalidStateErrName = (err as { name?: string })?.name ?? "";
        }
        const readAfterInvalid = await timedPort.readFile("queued/one.txt");
        const callsAfterInvalidState = getDirectoryCalls;

        await timedPort.writeFile("src-dir/a.txt", "a");
        await timedPort.writeFile("src-dir/b.txt", "b");

        let releaseRenameStuck!: () => void;
        const renameStuckGate = new Promise<void>((r) => {
          releaseRenameStuck = r;
        });
        let renameWriteCount = 0;
        fileProto.createSyncAccessHandle = async function () {
          renameWriteCount += 1;
          if (renameWriteCount === 2) {
            await renameStuckGate;
          }
          return origSync.call(this);
        };

        const callsBeforeRenameTimeout = getDirectoryCalls;
        let renameTimeoutErrName = "";
        try {
          await timedPort.rename("src-dir", "dst-dir");
        } catch (err) {
          renameTimeoutErrName = (err as { name?: string })?.name ?? "";
        }
        releaseRenameStuck();
        await new Promise((r) => setTimeout(r, 30));
        fileProto.createSyncAccessHandle = origSync;

        const srcA = await timedPort.readFile("src-dir/a.txt");
        const srcB = await timedPort.readFile("src-dir/b.txt");
        const callsAfterRenameTimeout = getDirectoryCalls;

        return {
          queuedBothSucceeded,
          copyTouchSucceeded,
          invalidStateErrName,
          readAfterInvalid,
          refreshedAfterInvalidState: callsAfterInvalidState > callsBeforeInvalidState,
          renameTimeoutErrName,
          srcPreserved: srcA === "a" && srcB === "b",
          refreshedAfterTimeout: callsAfterRenameTimeout > callsBeforeRenameTimeout,
        };
      } finally {
        fileProto.createWritable = origWritable;
        fileProto.createSyncAccessHandle = origSync;
        fileProto.getFile = origGetFile;
        storage.getDirectory = origGetDirectory;
        await timedPort.destroy();
      }
    }

    throw new Error(`Unknown worker action: ${action}`);
  } finally {
    await port.destroy();
  }
}
