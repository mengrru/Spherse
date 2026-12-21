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
        await port.writeFile("docs/write-sync.txt", "sync-text");
        await port.writeBinaryFile("docs/write-sync.bin", new Uint8Array([1, 2, 3]));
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
        createSyncAccessHandle?: () => Promise<{
          getSize(): number;
          truncate(size: number): void;
          write(buf: BufferSource, opts?: { at?: number }): number;
          flush(): void;
          close(): void;
        }>;
      };
      const origSync = proto.createSyncAccessHandle!;
      let lockErrorMappedToConflict = false;
      let lockErrorWriteIfMissingFalse = true;
      let nonEmptyRaceReturnedFalse = true;
      let nonEmptyRaceTruncated = false;
      proto.createSyncAccessHandle = async function () {
        throw new DOMException("locked by peer worker", "NoModificationAllowedError");
      };
      const fastPort = await OpfsFsPort.open(rootName, { lockRetryDelaysMs: [1] });
      try {
        try {
          await fastPort.appendFile("cas.jsonl", "blocked\n", { expectedSize: sizeAfter1 });
        } catch (err) {
          lockErrorMappedToConflict = err instanceof ConflictError;
        }
        lockErrorWriteIfMissingFalse = await fastPort.writeFileIfMissing("locked-new.jsonl", '{"seq":0}\n');

        proto.createSyncAccessHandle = async function () {
          const real = await origSync.call(this);
          return {
            getSize: () => 42,
            truncate: (size: number) => {
              nonEmptyRaceTruncated = true;
              real.truncate(size);
            },
            write: (buf: BufferSource, opts?: { at?: number }) => real.write(buf, opts),
            flush: () => real.flush(),
            close: () => real.close(),
          };
        };
        nonEmptyRaceReturnedFalse = await fastPort.writeFileIfMissing("raced-nonempty.jsonl", '{"seq":0}\n');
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
        nonEmptyRaceReturnedFalse,
        nonEmptyRaceTruncated,
      };
    }

    if (action === "serialize-cross-path-ops") {
      const peerPort = await OpfsFsPort.open(`${rootName}-peer`);
      const rootPort = await OpfsFsPort.open("");
      const rootJsonPath = `${rootName}-meta.json`;
      await port.writeFile("dir/a.txt", "a");
      await port.writeFile("dir/b.txt", "b");
      await port.writeFile("sessions/s1/00000000.jsonl", "line0\n");
      await peerPort.writeFile("peer.txt", "peer0");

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
          peerPort.writeFile("peer.txt", "peer1"),
          peerPort.readFile("peer.txt"),
          rootPort.writeFile(rootJsonPath, '{"ok":true}'),
          rootPort.readFile(rootJsonPath),
        ]);
      } finally {
        fileProto.createSyncAccessHandle = origSync;
        fileProto.createWritable = origWritable;
        fileProto.getFile = origGetFile;
        dirProto.values = origValues;
      }

      const result = {
        maxActive,
        trackedCount,
        a: await port.readFile("dir/a.txt"),
        c: await port.readFile("dir/c.txt"),
        log: await port.readFile("sessions/s1/00000000.jsonl"),
        peer: await peerPort.readFile("peer.txt"),
        rootJson: await rootPort.readFile(rootJsonPath),
      };
      await rootPort.unlink(rootJsonPath);
      await peerPort.destroy();
      return result;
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

    if (action === "slice-refresh-and-active-duration") {
      const storage = navigator.storage;
      const origGetDirectory = storage.getDirectory.bind(storage);
      let getDirectoryCalls = 0;
      storage.getDirectory = () => {
        getDirectoryCalls += 1;
        return origGetDirectory();
      };
      const fileProto = FileSystemFileHandle.prototype;
      const origGetFile = fileProto.getFile;

      try {
        await port.writeFile("media/sample.txt", "0123456789");
        await port.mkdirp("media/as-dir");

        const full = await port.readFileSlice("media/sample.txt");
        const ranged = await port.readFileSlice("media/sample.txt", () => ({ start: 2, end: 5 }));
        const skipped = await port.readFileSlice("media/sample.txt", () => "skip");
        const missing = await port.readFileSlice("media/missing.txt");
        const dirAsFile = await port.readFileSlice("media/as-dir");
        const statThroughFile = await port.stat("media/sample.txt/child");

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
          await port.readFile("media/sample.txt");
        } catch (err) {
          invalidStateErrName = (err as { name?: string })?.name ?? "";
        }
        const readAfterInvalid = await port.readFile("media/sample.txt");
        const callsAfterInvalidState = getDirectoryCalls;

        let observedDuration = 0;
        let delayOnce = true;
        fileProto.getFile = async function () {
          if (delayOnce) {
            delayOnce = false;
            await new Promise((r) => setTimeout(r, 25));
            observedDuration = OpfsFsPort.getActiveOpDurationMs();
          }
          return origGetFile.call(this);
        };
        await port.readFile("media/sample.txt");
        const durationAfterFinish = OpfsFsPort.getActiveOpDurationMs();

        const decoder = new TextDecoder();
        return {
          fullText: full?.data ? decoder.decode(full.data) : null,
          rangedText: ranged?.data ? decoder.decode(ranged.data) : null,
          skippedSize: skipped?.size ?? -1,
          skippedDataIsNull: skipped?.data === null,
          missingIsNull: missing === null,
          dirAsFileIsNull: dirAsFile === null,
          statThroughFileIsNull: statThroughFile === null,
          invalidStateErrName,
          readAfterInvalid,
          refreshedAfterInvalidState: callsAfterInvalidState > callsBeforeInvalidState,
          observedDuration,
          durationAfterFinish,
        };
      } finally {
        fileProto.getFile = origGetFile;
        storage.getDirectory = origGetDirectory;
      }
    }

    if (action === "fifo-ordering-and-deadlock-freedom") {
      const peerPort = await OpfsFsPort.open(`${rootName}-peer`);
      const rootPort = await OpfsFsPort.open("");
      const rootMetaPath = `${rootName}-stress-meta.json`;
      await port.writeFile("stories/ch1/scene.md", "scene-0");
      await port.writeFile("cards/panel.html", "<h1>Panel</h1>");

      const fileProto = FileSystemFileHandle.prototype as FileSystemFileHandle & {
        createSyncAccessHandle?: () => Promise<unknown>;
        getFile: FileSystemFileHandle["getFile"];
      };
      const dirProto = FileSystemDirectoryHandle.prototype;
      const origSync = fileProto.createSyncAccessHandle!;
      const origGetFile = fileProto.getFile;
      const origValues = dirProto.values;

      let active = 0;
      let maxActive = 0;
      const track = async <T>(fn: () => Promise<T>): Promise<T> => {
        active += 1;
        if (active > maxActive) maxActive = active;
        try {
          await new Promise((r) => setTimeout(r, 2));
          return await fn();
        } finally {
          active -= 1;
        }
      };

      fileProto.createSyncAccessHandle = function () {
        return track(() => origSync.call(this));
      };
      fileProto.getFile = function () {
        return track(() => origGetFile.call(this));
      };
      dirProto.values = function () {
        const inner = origValues.call(this);
        return (async function* (): FileSystemDirectoryHandleAsyncIterator<FileSystemHandle> {
          active += 1;
          if (active > maxActive) maxActive = active;
          try {
            await new Promise((r) => setTimeout(r, 2));
            for await (const entry of inner) {
              yield entry;
            }
          } finally {
            active -= 1;
          }
          return undefined;
        })();
      };

      const reentrantReads: Promise<unknown>[] = [];
      const stopWatch = port.watch("", (ev) => {
        if (ev.relPath === "seq.txt") {
          reentrantReads.push(port.stat("seq.txt"));
          reentrantReads.push(port.readFile("seq.txt"));
        }
      });

      try {
        const w1 = port.writeFile("seq.txt", "v1");
        const r1 = port.readFile("seq.txt");
        const a2 = port.appendFile("seq.txt", "-v2");
        const r2 = port.readFile("seq.txt");
        const badRead = port.readFile("does-not-exist.txt").then(
          () => "unexpected",
          (err: unknown) => (err as { name?: string })?.name ?? "error",
        );
        const badCas = port.appendFile("seq.txt", "-bad", { expectedSize: 9999 }).then(
          () => "unexpected",
          (err: unknown) => (err instanceof ConflictError ? "ConflictError" : "other"),
        );
        const w3 = port.writeFile("seq.txt", "v3");
        const r3 = port.readFile("seq.txt");

        const [, read1, , read2, missingErr, casErr, , read3] = await Promise.all([
          w1,
          r1,
          a2,
          r2,
          badRead,
          badCas,
          w3,
          r3,
        ]);
        await Promise.all(reentrantReads);

        const stressOps: Promise<unknown>[] = [];
        for (let i = 0; i < 30; i += 1) {
          stressOps.push(port.appendFile("sessions/s1/00000000.jsonl", `{"seq":${i}}\n`));
          stressOps.push(port.writeFile("sessions/s1/meta.json", JSON.stringify({ updatedAt: i })));
          stressOps.push(port.readdir("stories"));
          stressOps.push(port.stat("stories/ch1/scene.md"));
          stressOps.push(port.readFileSlice("cards/panel.html"));
          if (i % 3 === 0) {
            stressOps.push(peerPort.writeFile("data/state.data.json", JSON.stringify({ step: i })));
            stressOps.push(rootPort.writeFile(rootMetaPath, JSON.stringify({ step: i })));
          }
        }
        await Promise.all(stressOps);

        const logLines = (await port.readFile("sessions/s1/00000000.jsonl")).trim().split("\n");
        const finalMeta = JSON.parse(await port.readFile("sessions/s1/meta.json")) as { updatedAt: number };
        const finalPeer = JSON.parse(await peerPort.readFile("data/state.data.json")) as { step: number };
        const finalRoot = JSON.parse(await rootPort.readFile(rootMetaPath)) as { step: number };

        return {
          maxActive,
          causalReads: [read1, read2, read3],
          missingErr,
          casErr,
          reentrantCount: reentrantReads.length,
          logLineCount: logLines.length,
          firstLogLine: logLines[0],
          lastLogLine: logLines[logLines.length - 1],
          finalMetaUpdatedAt: finalMeta.updatedAt,
          finalPeerStep: finalPeer.step,
          finalRootStep: finalRoot.step,
        };
      } finally {
        stopWatch();
        fileProto.createSyncAccessHandle = origSync;
        fileProto.getFile = origGetFile;
        dirProto.values = origValues;
        await rootPort.unlink(rootMetaPath).catch(() => {});
        await peerPort.destroy();
      }
    }

    throw new Error(`Unknown worker action: ${action}`);
  } finally {
    await port.destroy();
  }
}
