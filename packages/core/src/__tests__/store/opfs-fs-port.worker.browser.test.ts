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
  it("uses createSyncAccessHandle instead of createWritable for appendFile without write amplification", async () => {
    const res = await runInDedicatedWorker<{
      syncCalls: number;
      writableCalls: number;
      lineCount: number;
      firstLine: string;
      lastLine: string;
    }>("append-uses-sync-handle");
    expect(res.syncCalls).toBe(60);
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

  it("serializes cross-path OPFS operations within one port instance so sync handles and reads never overlap", async () => {
    const res = await runInDedicatedWorker<{
      maxActive: number;
      trackedCount: number;
      a: string;
      c: string;
      log: string;
    }>("serialize-cross-path-ops");
    expect(res.maxActive).toBe(1);
    expect(res.trackedCount).toBeGreaterThanOrEqual(5);
    expect(res.a).toBe("a");
    expect(res.c).toBe("c");
    expect(res.log).toBe("line0\nline1\n");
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

  it("recovers queue and root handle on OPFS timeout without late overwrite, orphan deletion, or stale watch events", async () => {
    const res = await runInDedicatedWorker<{
      timeoutErrName: string;
      lateClosed: boolean;
      finalBytes: number[];
      eventsAfterRecoveryCount: number;
      eventsAfterLateResolveCount: number;
    }>("timeout-recovery-and-abort-guards");
    expect(res.timeoutErrName).toBe("TimeoutError");
    expect(res.lateClosed).toBe(true);
    expect(res.finalBytes).toEqual([9, 9, 9]);
    expect(res.eventsAfterRecoveryCount).toBe(1);
    expect(res.eventsAfterLateResolveCount).toBe(1);
  });

  it("starts timeout per slot, renews watchdog during copyTree, refreshes root handle, and preserves rename source on abort", async () => {
    const res = await runInDedicatedWorker<{
      queuedBothSucceeded: boolean;
      copyTouchSucceeded: boolean;
      invalidStateErrName: string;
      readAfterInvalid: string;
      refreshedAfterInvalidState: boolean;
      renameTimeoutErrName: string;
      srcPreserved: boolean;
      refreshedAfterTimeout: boolean;
    }>("timeout-slot-refresh-rename-and-copy-touch");
    expect(res.queuedBothSucceeded).toBe(true);
    expect(res.copyTouchSucceeded).toBe(true);
    expect(res.invalidStateErrName).toBe("InvalidStateError");
    expect(res.readAfterInvalid).toBe("one");
    expect(res.refreshedAfterInvalidState).toBe(true);
    expect(res.renameTimeoutErrName).toBe("TimeoutError");
    expect(res.srcPreserved).toBe(true);
    expect(res.refreshedAfterTimeout).toBe(true);
  });
});
