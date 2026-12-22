import { beforeEach, describe, expect, it, vi } from "vitest";
import { RpcErrorCode, UPLOAD_ERROR_CODES, type UploadResponse } from "@spherse/contracts";
import { RpcCallError } from "@spherse/rpc";
import type { Surface } from "../../lib/host-bridge";
import { ResourceError } from "../../lib/rpc/errors";
import type { ResourceClient } from "../../lib/rpc/resource-client";
import { invalidateProjectFileQueries } from "../../queries/content";
import { createMockResourceClient } from "../../test/rpc";

vi.mock("../../queries/content", () => ({
  invalidateProjectFileQueries: vi.fn(async () => {}),
}));

const { dispatchAction } = await import("../registry");
await import("./upload-file");

function makeResources(uploadFile?: (dirPath: string, file: File) => Promise<UploadResponse>) {
  const uploadMock = vi.fn(
    uploadFile ?? (async () => ({ path: "docs/a.png", bytes: 3, renamed: false })),
  );
  return Object.assign(createMockResourceClient({ uploadFile: uploadMock }), {
    uploadFile: uploadMock,
  });
}

function makeCtx(resources: ResourceClient | null, surface: Surface = "desktop") {
  const postMessage = vi.fn();
  return {
    rpc: null,
    resources,
    projectId: "proj-1",
    navigate: vi.fn(),
    openExternal: vi.fn(async () => {}),
    featureEnv: { surface, viewport: "wide" as const, pointer: "fine" as const },
    requestId: "req-1",
    source: { postMessage } as unknown as MessageEventSource,
    postMessage,
  };
}

function lastResponse(ctx: ReturnType<typeof makeCtx>) {
  const calls = ctx.postMessage.mock.calls;
  return calls[calls.length - 1]?.[0];
}

function pngBlob(): Blob {
  return new Blob(["abc"], { type: "image/png" });
}

function oversizedBlob(): Blob {
  const blob = pngBlob();
  Object.defineProperty(blob, "size", { value: 100 * 1024 * 1024 + 1 });
  return blob;
}

beforeEach(() => {
  vi.mocked(invalidateProjectFileQueries).mockClear();
});

describe("uploadFile action", () => {
  it("uploads a File and responds with the upload response", async () => {
    const resources = makeResources();
    const ctx = makeCtx(resources);
    const file = new File(["abc"], "a.png", { type: "image/png" });
    await dispatchAction("uploadFile", { dirPath: "docs", data: file }, ctx);
    expect(resources.uploadFile).toHaveBeenCalledWith("docs", file);
    expect(lastResponse(ctx)).toMatchObject({
      ok: true,
      data: { path: "docs/a.png", bytes: 3, renamed: false },
    });
    expect(invalidateProjectFileQueries).toHaveBeenCalledWith("proj-1", "docs/a.png");
  });

  it("uploads to the project root when dirPath is omitted", async () => {
    const resources = makeResources();
    const ctx = makeCtx(resources);
    const file = new File(["abc"], "a.png", { type: "image/png" });
    await dispatchAction("uploadFile", { data: file }, ctx);
    expect(resources.uploadFile).toHaveBeenCalledWith("", file);
  });

  it("wraps a plain Blob with the given name", async () => {
    const resources = makeResources();
    const ctx = makeCtx(resources);
    const blob = pngBlob();
    await dispatchAction("uploadFile", { dirPath: "docs", name: "b.jpg", data: blob }, ctx);
    expect(resources.uploadFile).toHaveBeenCalledTimes(1);
    const [dirPath, file] = resources.uploadFile.mock.calls[0];
    expect(dirPath).toBe("docs");
    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe("b.jpg");
  });

  it("renames a File when an explicit name is provided", async () => {
    const resources = makeResources();
    const ctx = makeCtx(resources);
    const file = new File(["<html>"], "evil.html", { type: "text/html" });
    await dispatchAction("uploadFile", { dirPath: "docs", name: "ok.png", data: file }, ctx);
    const [, uploaded] = resources.uploadFile.mock.calls[0];
    expect(uploaded).toBeInstanceOf(File);
    expect(uploaded.name).toBe("ok.png");
    expect(lastResponse(ctx)).toMatchObject({ ok: true });
  });

  it("rejects non-Blob data", async () => {
    const ctx = makeCtx(makeResources());
    await dispatchAction("uploadFile", { name: "a.png", data: "not a blob" }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });
  });

  it("rejects a Blob without a name", async () => {
    const ctx = makeCtx(makeResources());
    await dispatchAction("uploadFile", { data: pngBlob() }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });
  });

  it("rejects an explicitly blank name instead of falling back to File.name", async () => {
    const resources = makeResources();
    const ctx = makeCtx(resources);
    const file = new File(["abc"], "a.png", { type: "image/png" });
    await dispatchAction("uploadFile", { name: "  ", data: file }, ctx);
    expect(resources.uploadFile).not.toHaveBeenCalled();
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });
  });

  it("rejects unsupported extensions", async () => {
    const ctx = makeCtx(makeResources());
    await dispatchAction(
      "uploadFile",
      { data: new File(["x"], "tool.exe"), dirPath: "docs" },
      ctx,
    );
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "unsupported_type" } });

    await dispatchAction(
      "uploadFile",
      { data: new File(["x"], "page.html"), dirPath: "docs" },
      ctx,
    );
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "unsupported_type" } });

    await dispatchAction("uploadFile", { data: new File(["x"], "README"), dirPath: "docs" }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "unsupported_type" } });
  });

  it("matches extensions case-insensitively", async () => {
    const resources = makeResources();
    const ctx = makeCtx(resources);
    await dispatchAction(
      "uploadFile",
      { data: new File(["abc"], "IMG.PNG", { type: "image/png" }), dirPath: "docs" },
      ctx,
    );
    expect(lastResponse(ctx)).toMatchObject({ ok: true });
  });

  it("rejects files over 100MB before hitting the server", async () => {
    const resources = makeResources();
    const ctx = makeCtx(resources);
    await dispatchAction("uploadFile", { name: "big.png", data: oversizedBlob() }, ctx);
    expect(resources.uploadFile).not.toHaveBeenCalled();
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "file_too_large" } });
  });

  it("forbids dirPath inside the .spherse subtree", async () => {
    const ctx = makeCtx(makeResources());
    await dispatchAction("uploadFile", { dirPath: ".spherse/skills", name: "a.png", data: pngBlob() }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "forbidden" } });

    await dispatchAction("uploadFile", { dirPath: ".Spherse/x", name: "a.png", data: pngBlob() }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "forbidden" } });
  });

  it("rejects non-normalizable dirPath forms", async () => {
    const ctx = makeCtx(makeResources());
    const cases = [
      "/etc",
      "docs\\sub",
      "foo/../.spherse/skills",
      "docs/..",
      "docs/./sub",
      "docs//sub",
      42,
    ];
    for (const dirPath of cases) {
      await dispatchAction("uploadFile", { dirPath, name: "a.png", data: pngBlob() }, ctx);
      expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });
    }
  });

  it("rejects names containing path separators instead of rewriting", async () => {
    const ctx = makeCtx(makeResources());
    await dispatchAction("uploadFile", { name: "a/b.png", data: pngBlob() }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });
  });

  it("uploads on web hosts as well", async () => {
    const resources = makeResources();
    const ctx = makeCtx(resources, "web");
    const file = new File(["abc"], "a.png", { type: "image/png" });
    await dispatchAction("uploadFile", { data: file }, ctx);
    expect(resources.uploadFile).toHaveBeenCalledWith("", file);
    expect(lastResponse(ctx)).toMatchObject({ ok: true });
  });

  it("uploads on browser surface as well", async () => {
    const resources = makeResources();
    const ctx = makeCtx(resources, "browser");
    const file = new File(["abc"], "a.png", { type: "image/png" });
    await dispatchAction("uploadFile", { data: file }, ctx);
    expect(resources.uploadFile).toHaveBeenCalledWith("", file);
    expect(lastResponse(ctx)).toMatchObject({ ok: true });
  });

  it("maps backend FILE_TOO_LARGE ResourceError to file_too_large (e.g. browser 20 MB cap)", async () => {
    const resources = makeResources(async () => {
      throw new ResourceError("File too large (max 20 MB)", 400, UPLOAD_ERROR_CODES.FILE_TOO_LARGE);
    });
    const ctx = makeCtx(resources, "browser");
    const file = new File(["abc"], "big.png", { type: "image/png" });
    await dispatchAction("uploadFile", { data: file }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "file_too_large" } });
    expect(invalidateProjectFileQueries).not.toHaveBeenCalled();
  });

  it("maps backend FILE_TOO_LARGE RpcCallError to file_too_large", async () => {
    const resources = makeResources(async () => {
      throw new RpcCallError("File too large (max 20 MB)", RpcErrorCode.InvalidParams, {
        code: UPLOAD_ERROR_CODES.FILE_TOO_LARGE,
      });
    });
    const ctx = makeCtx(resources, "browser");
    const file = new File(["abc"], "big.png", { type: "image/png" });
    await dispatchAction("uploadFile", { data: file }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "file_too_large" } });
    expect(invalidateProjectFileQueries).not.toHaveBeenCalled();
  });

  it("fails with bad_request when resources is missing", async () => {
    const ctx = makeCtx(null);
    await dispatchAction("uploadFile", { name: "a.png", data: pngBlob() }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });
  });

  it("fails with upload_failed when the server rejects the upload", async () => {
    const resources = makeResources(async () => {
      throw new Error("boom");
    });
    const ctx = makeCtx(resources);
    await dispatchAction(
      "uploadFile",
      { data: new File(["abc"], "a.png", { type: "image/png" }), dirPath: "missing" },
      ctx,
    );
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "upload_failed" } });
    expect(invalidateProjectFileQueries).not.toHaveBeenCalled();
  });
});
