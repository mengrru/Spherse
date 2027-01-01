import { afterEach, describe, expect, it, vi } from "vitest";
import { UPLOAD_ERROR_CODES } from "@spherse/contracts";
import type { RpcClient } from "@spherse/rpc";
import { ResourceError } from "./errors";
import { MAX_BROWSER_FILE_ATTACHMENT_BYTES, MAX_FILE_ATTACHMENT_BYTES } from "@spherse/contracts";
import { createResourceClient } from "./resource-client";
import { setLocalRuntimeTransportFactory } from "./shared";

function makeRpcClient() {
  return {
    call: vi.fn(),
  } as unknown as RpcClient & { call: ReturnType<typeof vi.fn> };
}

describe("createResourceClient", () => {
  afterEach(() => {
    setLocalRuntimeTransportFactory(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("builds preview URLs with ticket for remote authed connections and without ticket for local/unauthed", () => {
    const rpc = makeRpcClient();
    const authed = createResourceClient(
      "http://localhost:53972",
      "p1",
      "tok",
      rpc,
      () => "tkt-1",
    );
    expect(authed.getPreviewUrl("docs/hello world.html")).toBe(
      "http://localhost:53972/api/projects/p1/preview/__ticket/tkt-1/docs/hello%20world.html",
    );
    expect(authed.getPreviewUrl("a.css", 3)).toBe(
      "http://localhost:53972/api/projects/p1/preview/__ticket/tkt-1/a.css?v=3",
    );

    const noTicket = createResourceClient("http://localhost:53972", "p1", "tok", rpc, () => null);
    expect(noTicket.getPreviewUrl("a.html")).toBe("");

    const unauthed = createResourceClient("http://localhost:53972", "p1", null, rpc);
    expect(unauthed.getPreviewUrl("a.html")).toBe(
      "http://localhost:53972/api/projects/p1/preview/a.html",
    );
  });

  it("uploads files over HTTP with trimmed/encoded dirPath and maps errors to ResourceError with code", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ path: "sub dir/nested/a.txt", bytes: 3, renamed: false }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "too large", code: UPLOAD_ERROR_CODES.FILE_TOO_LARGE }), {
          status: 413,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const resources = createResourceClient("http://localhost:53972", "p1", "tok", makeRpcClient());
    expect(resources.maxFileAttachmentBytes).toBe(MAX_FILE_ATTACHMENT_BYTES);
    const file = new File(["abc"], "a.txt", { type: "text/plain" });
    const uploaded = await resources.uploadFile("/sub dir/nested/", file);
    expect(uploaded).toEqual({ path: "sub dir/nested/a.txt", bytes: 3, renamed: false });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "http://localhost:53972/api/projects/p1/upload/sub%20dir/nested",
      expect.objectContaining({
        method: "POST",
        headers: { Authorization: "Bearer tok" },
      }),
    );

    await expect(resources.uploadFile("sub/dir", file)).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ResourceError &&
        err.status === 413 &&
        err.code === UPLOAD_ERROR_CODES.FILE_TOO_LARGE,
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "http://localhost:53972/api/projects/p1/upload/sub/dir",
      expect.objectContaining({
        method: "POST",
        headers: { Authorization: "Bearer tok" },
      }),
    );
  });

  it("uploads attachments over HTTP, validates response, and handles JSON null error bodies safely", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            type: "image",
            path: ".spherse/attachments/img.png",
            mimeType: "image/png",
            bytes: 4,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response("null", { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);

    const resources = createResourceClient("http://localhost:53972", "p1", "tok", makeRpcClient());
    expect(resources.maxFileAttachmentBytes).toBe(MAX_FILE_ATTACHMENT_BYTES);
    const blob = new Blob(["1234"], { type: "image/png" });
    const attached = await resources.uploadAttachedImage(blob, { width: 100, height: 50 });
    expect(attached.path).toBe(".spherse/attachments/img.png");
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "http://localhost:53972/api/projects/p1/attachments",
      expect.objectContaining({
        method: "POST",
        headers: { Authorization: "Bearer tok" },
      }),
    );

    await expect(resources.uploadAttachedImage(blob)).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ResourceError && err.status === 400 && err.message === "request failed",
    );
  });

  it("routes uploadFile and uploadAttachedImage through RPC on local browser runtime", async () => {
    setLocalRuntimeTransportFactory(() => ({
      connect: vi.fn(async () => {}),
      send: vi.fn(),
      onFrame: () => () => {},
      onClosed: () => () => {},
      close: vi.fn(),
    }));
    const rpc = makeRpcClient();
    rpc.call
      .mockResolvedValueOnce({ path: "notes/a.txt", bytes: 3, renamed: false })
      .mockResolvedValueOnce({
        type: "image",
        path: ".spherse/attachments/img.png",
        mimeType: "image/png",
        bytes: 4,
      });

    const resources = createResourceClient(window.location.origin, "p1", null, rpc);
    expect(resources.maxFileAttachmentBytes).toBe(MAX_BROWSER_FILE_ATTACHMENT_BYTES);
    const file = new File(["abc"], "a.txt", { type: "text/plain" });
    const uploaded = await resources.uploadFile("notes", file);
    expect(uploaded.path).toBe("notes/a.txt");
    expect(rpc.call).toHaveBeenNthCalledWith(1, "content.upload", {
      projectId: "p1",
      dirPath: "notes",
      file,
      filename: "a.txt",
    });

    const blob = new Blob(["1234"], { type: "image/png" });
    const attached = await resources.uploadAttachedImage(blob, { width: 100, height: 50 });
    expect(attached.path).toBe(".spherse/attachments/img.png");
    expect(rpc.call).toHaveBeenNthCalledWith(2, "attachments.upload", {
      projectId: "p1",
      file: blob,
      kind: "image",
      width: 100,
      height: 50,
    });

    rpc.call.mockResolvedValueOnce({
      type: "file",
      path: ".spherse/attachments/doc.pdf",
      mimeType: "application/pdf",
      name: "doc.pdf",
      bytes: 7,
    });
    const pdf = new File(["%PDF-1."], "doc.pdf", { type: "application/pdf" });
    const attachedFile = await resources.uploadAttachment(pdf, { kind: "file", filename: "doc.pdf" });
    expect(attachedFile.type).toBe("file");
    expect(rpc.call).toHaveBeenNthCalledWith(3, "attachments.upload", {
      projectId: "p1",
      file: pdf,
      kind: "file",
      filename: "doc.pdf",
    });

    await expect(resources.downloadFile(".spherse/attachments/doc.pdf")).rejects.toSatisfy(
      (err: unknown) => err instanceof ResourceError && err.status === 501,
    );
  });

  it("appends kind before file in multipart FormData when uploading file attachments over HTTP", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          type: "file",
          path: ".spherse/attachments/1-abcdef12.pdf",
          mimeType: "application/pdf",
          name: "spec.pdf",
          bytes: 8,
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const resources = createResourceClient("http://localhost:53972", "p1", "tok", makeRpcClient());
    expect(resources.maxFileAttachmentBytes).toBe(MAX_FILE_ATTACHMENT_BYTES);
    const pdf = new File(["%PDF-1.7"], "spec.pdf", { type: "application/pdf" });
    const res = await resources.uploadAttachment(pdf, { kind: "file", filename: "spec.pdf" });
    expect(res.name).toBe("spec.pdf");

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const form = init.body as FormData;
    expect([...form.keys()]).toEqual(["kind", "file"]);
    expect(form.get("kind")).toBe("file");
  });

  it("downloads files over HTTP and throws ResourceError on non-OK response", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("hello", { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "missing" }), { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);

    const resources = createResourceClient("http://localhost:53972", "p1", "tok", makeRpcClient());
    expect(resources.maxFileAttachmentBytes).toBe(MAX_FILE_ATTACHMENT_BYTES);
    const blob = await resources.downloadFile("a/b.txt");
    expect(await blob.text()).toBe("hello");
    await expect(resources.downloadFile("missing.txt")).rejects.toSatisfy(
      (err: unknown) => err instanceof ResourceError && err.status === 404,
    );
  });
});
