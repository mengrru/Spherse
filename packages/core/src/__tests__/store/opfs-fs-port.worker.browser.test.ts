import { describe, expect, it } from "vitest";

function runInDedicatedWorker<T>(action: string): Promise<T> {
  const rootName = `opfs-worker-${action}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return new Promise<T>((resolve, reject) => {
    const worker = new Worker(new URL("./opfs-sync-worker.ts", import.meta.url), {
      type: "module",
    });
    const cleanup = () => {
      worker.terminate();
    };
    worker.onerror = (err) => {
      cleanup();
      reject(new Error(err.message || "worker error"));
    };
    worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; result?: T; error?: string }>) => {
      cleanup();
      if (ev.data.ok) resolve(ev.data.result as T);
      else reject(new Error(ev.data.error ?? "worker action failed"));
    };
    worker.postMessage({ id: 1, action, rootName });
  });
}

describe("OpfsFsPort inside DedicatedWorker (createSyncAccessHandle)", () => {
  it("uses createSyncAccessHandle instead of createWritable for writes and appendFile inside DedicatedWorker", async () => {
    const res = await runInDedicatedWorker<{
      syncCalls: number;
      writableCalls: number;
      lineCount: number;
      firstLine: string;
      lastLine: string;
    }>("append-uses-sync-handle");
    expect(res.syncCalls).toBe(62);
    expect(res.writableCalls).toBe(0);
    expect(res.lineCount).toBe(60);
    expect(res.firstLine).toBe('{"seq":0}');
    expect(res.lastLine).toBe('{"seq":59}');
  });

  it("serializes concurrent path and tree operations without NoModificationAllowedError or deadlock", async () => {
    const res = await runInDedicatedWorker<{
      lineCount: number;
      movedStat: unknown;
      treeMovedContent: string;
      treeRmStat: unknown;
    }>("concurrent-ops-no-lock-error");
    expect(res.lineCount).toBe(21);
    expect(res.movedStat).toBeNull();
    expect(res.treeMovedContent).toBe("1");
    expect(res.treeRmStat).toBeNull();
  });

  it("truncates back to original size and closes handle when sync append fails mid-write", async () => {
    const res = await runInDedicatedWorker<{
      errorMessage: string;
      closeCount: number;
      after: string;
      recovered: string;
    }>("append-rollback-on-error");
    expect(res.errorMessage).toContain("Simulated mid-append failure");
    expect(res.closeCount).toBe(1);
    expect(res.after).toBe("keep\n");
    expect(res.recovered).toBe("keep\nnext\n");
  });

  it("falls back to createSyncAccessHandle when createWritable is absent (Safari) and cleans orphan files on error", async () => {
    const res = await runInDedicatedWorker<{
      text: string;
      bin: number[];
      orphanErrorName: string;
      orphanStat: unknown;
    }>("safari-fallback-without-createWritable");
    expect(res.text).toBe("hello safari");
    expect(res.bin).toEqual([7, 8, 9]);
    expect(res.orphanErrorName).toBe("QuotaExceededError");
    expect(res.orphanStat).toBeNull();
  });

  it("enforces expectedSize CAS in SyncAccessHandle without phantom files and keeps writeFileIfMissing atomic", async () => {
    const res = await runInDedicatedWorker<{
      staleConflict: boolean;
      missingConflict: boolean;
      phantomStat: unknown;
      phantomDirStat: unknown;
      content: string;
      createdTrueCount: number;
      chunk0Content: string;
      lockErrorMappedToConflict: boolean;
      lockErrorWriteIfMissingFalse: boolean;
      nonEmptyRaceReturnedFalse: boolean;
      nonEmptyRaceTruncated: boolean;
    }>("append-expected-size-cas");
    expect(res.staleConflict).toBe(true);
    expect(res.missingConflict).toBe(true);
    expect(res.phantomStat).toBeNull();
    expect(res.phantomDirStat).toBeNull();
    expect(res.content).toBe("line0\nline1\n");
    expect(res.createdTrueCount).toBe(1);
    expect(['{"seq":0,"w":"a"}\n', '{"seq":0,"w":"b"}\n']).toContain(res.chunk0Content);
    expect(res.lockErrorMappedToConflict).toBe(true);
    expect(res.lockErrorWriteIfMissingFalse).toBe(false);
    expect(res.nonEmptyRaceReturnedFalse).toBe(false);
    expect(res.nonEmptyRaceTruncated).toBe(false);
  });

  it("serializes cross-path and cross-instance OPFS operations globally so sync handles and reads never overlap", async () => {
    const res = await runInDedicatedWorker<{
      maxActive: number;
      trackedCount: number;
      a: string;
      c: string;
      log: string;
      peer: string;
      rootJson: string;
    }>("serialize-cross-path-ops");
    expect(res.maxActive).toBe(1);
    expect(res.trackedCount).toBeGreaterThanOrEqual(9);
    expect(res.a).toBe("a");
    expect(res.c).toBe("c");
    expect(res.log).toBe("line0\nline1\n");
    expect(res.peer).toBe("peer1");
    expect(res.rootJson).toBe('{"ok":true}');
  });

  it("retries transient NoModificationAllowedError and NotReadableError across read, stat, write, CAS append, and unlink", async () => {
    const res = await runInDedicatedWorker<{
      readText: string;
      statSize: number;
      logText: string;
      tempStat: unknown;
    }>("transient-lock-retry");
    expect(res.readText).toBe("v2");
    expect(res.statSize).toBe(2);
    expect(res.logText).toBe("l0\nl1\n");
    expect(res.tempStat).toBeNull();
  });

  it("supports single-slot readFileSlice, refreshes cached root on InvalidStateError, and tracks active OPFS step duration", async () => {
    const res = await runInDedicatedWorker<{
      fullText: string | null;
      rangedText: string | null;
      skippedSize: number;
      skippedDataIsNull: boolean;
      missingIsNull: boolean;
      dirAsFileIsNull: boolean;
      statThroughFileIsNull: boolean;
      invalidStateErrName: string;
      readAfterInvalid: string;
      refreshedAfterInvalidState: boolean;
      observedDuration: number;
      durationAfterFinish: number;
    }>("slice-refresh-and-active-duration");
    expect(res.fullText).toBe("0123456789");
    expect(res.rangedText).toBe("2345");
    expect(res.skippedSize).toBe(10);
    expect(res.skippedDataIsNull).toBe(true);
    expect(res.missingIsNull).toBe(true);
    expect(res.dirAsFileIsNull).toBe(true);
    expect(res.statThroughFileIsNull).toBe(true);
    expect(res.invalidStateErrName).toBe("InvalidStateError");
    expect(res.readAfterInvalid).toBe("0123456789");
    expect(res.refreshedAfterInvalidState).toBe(true);
    expect(res.observedDuration).toBeGreaterThanOrEqual(15);
    expect(res.durationAfterFinish).toBe(0);
  });

  it("preserves strict FIFO causal read/write ordering, avoids watch re-entrancy deadlocks, and survives mixed streaming stress", async () => {
    const res = await runInDedicatedWorker<{
      maxActive: number;
      causalReads: string[];
      missingErr: string;
      casErr: string;
      reentrantCount: number;
      logLineCount: number;
      firstLogLine: string;
      lastLogLine: string;
      finalMetaUpdatedAt: number;
      finalPeerStep: number;
      finalRootStep: number;
    }>("fifo-ordering-and-deadlock-freedom");
    expect(res.maxActive).toBe(1);
    expect(res.causalReads).toEqual(["v1", "v1-v2", "v3"]);
    expect(res.missingErr).toBe("NotFoundError");
    expect(res.casErr).toBe("ConflictError");
    expect(res.reentrantCount).toBe(6);
    expect(res.logLineCount).toBe(30);
    expect(res.firstLogLine).toBe('{"seq":0}');
    expect(res.lastLogLine).toBe('{"seq":29}');
    expect(res.finalMetaUpdatedAt).toBe(29);
    expect(res.finalPeerStep).toBe(27);
    expect(res.finalRootStep).toBe(27);
  });
});
