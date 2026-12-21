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

describe("OpfsFsPort inside DedicatedWorker (OpfsDriver + createSyncAccessHandle)", () => {
  it("uses createSyncAccessHandle instead of createWritable for writes and appends", async () => {
    const res = await runInDedicatedWorker<{
      syncCalls: number;
      writableCalls: number;
      lineCount: number;
      firstLine: string;
      lastLine: string;
      docText: string;
    }>("append-uses-sync-handle");
    expect(res.syncCalls).toBe(61);
    expect(res.writableCalls).toBe(0);
    expect(res.lineCount).toBe(60);
    expect(res.firstLine).toBe('{"seq":0}');
    expect(res.lastLine).toBe('{"seq":59}');
    expect(res.docText).toBe("sync-written");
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

  it("preserves FIFO ordering across streaming appends and concurrent reads/slices without watcher re-entrancy deadlock", async () => {
    const res = await runInDedicatedWorker<{
      lineCount: number;
      monotonicReads: boolean;
      watcherReads: number;
      sliceBytesTotal: number;
      dirListings: number;
    }>("fifo-streaming-and-watcher-stress");
    expect(res.lineCount).toBe(30);
    expect(res.monotonicReads).toBe(true);
    expect(res.watcherReads).toBe(30);
    expect(res.sliceBytesTotal).toBeGreaterThan(0);
    expect(res.dirListings).toBe(30);
  });

  it("retries transient NoModificationAllowedError and NotReadableError, recovers stale root before side effects, and never replays mid-write UnknownError", async () => {
    const res = await runInDedicatedWorker<{
      writeAttempts: number;
      readAttempts: number;
      recoveredText: string;
      getDirectoryCalls: number;
      midAppendCalls: number;
      midAppendFailed: boolean;
    }>("transient-retry-and-stale-root");
    expect(res.writeAttempts).toBe(3);
    expect(res.readAttempts).toBe(3);
    expect(res.recoveredText).toBe("after-stale-root");
    expect(res.getDirectoryCalls).toBeGreaterThanOrEqual(2);
    expect(res.midAppendFailed).toBe(true);
    expect(res.midAppendCalls).toBe(1);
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
  });
});
