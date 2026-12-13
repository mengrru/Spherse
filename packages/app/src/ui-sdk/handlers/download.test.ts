import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetRateLimit } from "../rate-limit";

const { dispatchAction } = await import("../registry");
await import("./download");

function makeCtx(saveBlob?: (filename: string, blob: Blob) => Promise<void>) {
  const postMessage = vi.fn();
  const source = { postMessage } as unknown as MessageEventSource;
  return {
    client: null,
    projectId: "p1",
    navigate: vi.fn(),
    featureEnv: { surface: "desktop" as const, viewport: "wide" as const, pointer: "fine" as const },
    openExternal: vi.fn(),
    saveBlob,
    requestId: "req-1",
    source,
    postMessage,
  };
}

describe("downloadFile action", () => {
  beforeEach(() => resetRateLimit());

  it("exports string and Blob payloads via saveBlob", async () => {
    const saveBlob = vi.fn(async () => {});
    const ctx = makeCtx(saveBlob);

    await dispatchAction(
      "downloadFile",
      { data: "a,b\n1,2", filename: "report.csv", mimeType: "text/csv" },
      ctx,
    );

    expect(saveBlob).toHaveBeenCalledTimes(1);
    const [filename, blob] = saveBlob.mock.calls[0] as unknown as [string, Blob];
    expect(filename).toBe("report.csv");
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe("text/csv");
    expect(ctx.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ok: true, requestId: "req-1" }),
      "*",
    );
  });

  it("rejects dangerous extensions, trailing dots/spaces, and BiDi/control characters", async () => {
    const saveBlob = vi.fn(async () => {});

    for (const badExt of ["run.exe", "script.sh", "link.lnk", "app.hta", "mac.webloc", "pkg.dmg"]) {
      const ctx = makeCtx(saveBlob);
      await dispatchAction("downloadFile", { data: "x", filename: badExt }, ctx);
      expect(ctx.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ ok: false, data: { error: "unsupported_type" } }),
        "*",
      );
    }

    for (const badName of ["", "evil.exe.", "evil.txt ", "a/b.txt", "a\u202Etxt.exe", "bad\x00.txt", "a:b.txt"]) {
      const ctx = makeCtx(saveBlob);
      await dispatchAction("downloadFile", { data: "x", filename: badName }, ctx);
      expect(ctx.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ ok: false, data: { error: "bad_request" } }),
        "*",
      );
    }

    expect(saveBlob).not.toHaveBeenCalled();
  });

  it("enforces size limit and per-frame download rate limit", async () => {
    const saveBlob = vi.fn(async () => {});
    const big = new Blob([new Uint8Array(10)]);
    Object.defineProperty(big, "size", { value: 50 * 1024 * 1024 + 1 });
    const ctxBig = makeCtx(saveBlob);
    await dispatchAction("downloadFile", { data: big, filename: "huge.bin" }, ctxBig);
    expect(ctxBig.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, data: { error: "file_too_large" } }),
      "*",
    );

    const ctx = makeCtx(saveBlob);
    for (let i = 0; i < 10; i++) {
      await dispatchAction("downloadFile", { data: "ok", filename: `f${i}.txt` }, ctx);
    }
    ctx.postMessage.mockClear();
    await dispatchAction("downloadFile", { data: "ok", filename: "overflow.txt" }, ctx);
    expect(ctx.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, data: { error: "rate_limited" } }),
      "*",
    );
  });
});
