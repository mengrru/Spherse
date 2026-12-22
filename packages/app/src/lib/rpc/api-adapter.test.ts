import { afterEach, describe, expect, it, vi } from "vitest";
import { CONTENT_ERROR_CODES, RpcErrorCode, UPLOAD_ERROR_CODES } from "@spherse/contracts";
import { ApiError } from "../api";
import { RpcCallError } from "@spherse/rpc";
import { createRpcApiClient, createRpcGlobalApiClient } from "./api-adapter";
import { setLocalRuntimeTransportFactory } from "./shared";

class FakeRpc {
  calls: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
  queues = new Map<string, unknown[]>();

  respond(method: string, ...values: unknown[]): void {
    const queue = this.queues.get(method) ?? [];
    queue.push(...values);
    this.queues.set(method, queue);
  }

  call<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    this.calls.push({ method, params });
    const queue = this.queues.get(method);
    const value = queue?.length ? queue.shift() : { ok: true };
    return Promise.resolve(value as T);
  }

  lastOf(method: string) {
    return this.calls.filter((c) => c.method === method).at(-1);
  }
}

function ok(payload: Record<string, unknown> = {}) {
  return { ok: true, ...payload };
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });
}

const SESSION_INFO = {
  id: "s1",
  agentId: "a1",
  createdAt: 1,
  updatedAt: 1,
  status: "active",
};

describe("rpc api adapter mapping", () => {
  it("maps sessions methods with correct params", async () => {
    const rpc = new FakeRpc();
    rpc.respond("agents.list", []);
    rpc.respond("sessions.create", { sessionId: "s1" }, { sessionId: "s2" });
    rpc.respond("sessions.listByAgent", { items: [SESSION_INFO], hasMore: false }, [SESSION_INFO]);
    rpc.respond("sessions.sendMessage", ok());
    rpc.respond("sessions.delete", ok());
    const client = createRpcApiClient("http://x", "p1", null, rpc as never);

    await client.listAgents();
    expect(rpc.lastOf("agents.list")?.params).toEqual({ projectId: "p1" });

    await client.createSession("a1", "t");
    expect(rpc.lastOf("sessions.create")?.params).toEqual({ projectId: "p1", agentId: "a1", title: "t" });
    await client.createSession("a1");
    expect(rpc.lastOf("sessions.create")?.params).toEqual({ projectId: "p1", agentId: "a1" });

    await client.listSessionsPage("a1", { limit: 5, offset: 10 });
    expect(rpc.lastOf("sessions.listByAgent")?.params).toEqual({
      projectId: "p1",
      agentId: "a1",
      limit: 5,
      offset: 10,
    });
    await client.listSessions("a1");
    expect(rpc.lastOf("sessions.listByAgent")?.params).toEqual({ projectId: "p1", agentId: "a1" });

    await client.sendMessage("a1", "s1", "hi");
    expect(rpc.lastOf("sessions.sendMessage")?.params).toEqual({
      projectId: "p1",
      agentId: "a1",
      sessionId: "s1",
      content: "hi",
    });

    await client.deleteSession("a1", "s1");
    expect(rpc.lastOf("sessions.delete")?.params).toEqual({ projectId: "p1", agentId: "a1", sessionId: "s1" });
  });

  it("maps content and data methods", async () => {
    const rpc = new FakeRpc();
    rpc.respond("content.read", { path: "a.md", content: "x", binary: false });
    rpc.respond("content.list", []);
    rpc.respond("data.read", { version: "1", value: null });
    rpc.respond("data.rawSet", { version: "2" });
    rpc.respond("content.save", ok());
    rpc.respond("content.mkdir", ok());
    rpc.respond("content.rename", ok());
    const client = createRpcApiClient("http://x", "p1", null, rpc as never);

    await client.saveContent("a.md", "x");
    expect(rpc.lastOf("content.save")?.params).toEqual({ projectId: "p1", path: "a.md", content: "x" });

    await client.mkdir("d");
    expect(rpc.lastOf("content.mkdir")?.params).toEqual({ projectId: "p1", path: "d" });

    await client.renameContent("a.md", "b.md");
    expect(rpc.lastOf("content.rename")?.params).toEqual({ projectId: "p1", path: "a.md", to: "b.md" });

    await client.listContent("");
    expect(rpc.lastOf("content.list")?.params).toEqual({ projectId: "p1" });
    await client.listContent("sub");
    expect(rpc.lastOf("content.list")?.params).toEqual({ projectId: "p1", path: "sub" });

    await client.dataRawSet({ file: "f.json", key: "k", value: 1 });
    expect(rpc.lastOf("data.rawSet")?.params).toEqual({
      projectId: "p1",
      file: "f.json",
      key: "k",
      value: 1,
    });
  });

  it("maps agent methods and preserves fallback defaults", async () => {
    const rpc = new FakeRpc();
    rpc.respond("agents.getMcp", { servers: [] });
    rpc.respond("agents.getTheme", "body{}");
    rpc.respond("agents.getRaw", { content: "yaml" });
    rpc.respond("agents.updateMcp", { servers: [] });
    const client = createRpcApiClient("http://x", "p1", null, rpc as never);

    rpc.respond("agents.getMcp", undefined);
    const fallback = await client.getAgentMcp("a1");
    expect(fallback).toEqual({ servers: [] });

    await client.updateAgentMcp("a1", { servers: [] });
    expect(rpc.lastOf("agents.updateMcp")?.params).toEqual({ projectId: "p1", id: "a1", servers: [] });

    rpc.respond("agents.getRaw", { content: "yaml" });
    await expect(client.getAgentRaw("a1")).resolves.toBe("yaml");

    rpc.respond("agents.getTheme", "body{}");
    await expect(client.getAgentTheme("a1")).resolves.toBe("body{}");
  });

  it("maps settings and trigger methods", async () => {
    const rpc = new FakeRpc();
    rpc.respond("settings.getAiAccess", { ok: true, deniedPaths: [] });
    rpc.respond("settings.updateAiAccess", { ok: true, deniedPaths: [] });
    rpc.respond("settings.updateTheme", { ok: true });
    rpc.respond("triggers.create", {
      id: "t1",
      agentId: "a1",
      type: "time",
      mode: "new_session",
      message: "m",
      notify: false,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    });
    rpc.respond("triggers.logs", []);
    const client = createRpcApiClient("http://x", "p1", null, rpc as never);

    await client.updateAiAccessSettings(["/x"]);
    expect(rpc.lastOf("settings.updateAiAccess")?.params).toEqual({ projectId: "p1", deniedPaths: ["/x"] });

    await client.updateThemeSettings("body{}");
    expect(rpc.lastOf("settings.updateTheme")?.params).toEqual({ projectId: "p1", content: "body{}" });

    await client.createTrigger("a1", {
      type: "time",
      cron: "* * * * *",
      mode: "new_session",
      message: "m",
      notify: false,
    });
    expect(rpc.lastOf("triggers.create")?.params).toEqual({
      projectId: "p1",
      agentId: "a1",
      type: "time",
      cron: "* * * * *",
      mode: "new_session",
      message: "m",
      notify: false,
    });

    await client.getTriggerLogs("a1", 5);
    expect(rpc.lastOf("triggers.logs")?.params).toEqual({ projectId: "p1", agentId: "a1", limit: 5 });
  });

  it("keeps preview and resource plane URLs on HTTP using scoped preview tickets", async () => {
    const rpc = new FakeRpc();
    const client = createRpcApiClient("http://x", "p1", "tok", rpc as never, () => "tkt-1");
    expect(client.getPreviewUrl("a/b.md", 3)).toBe(
      "http://x/api/projects/p1/preview/__ticket/tkt-1/a/b.md?v=3",
    );
    const noTicket = createRpcApiClient("http://x", "p1", "tok", rpc as never, () => null);
    expect(noTicket.getPreviewUrl("a/b.md")).toBe("");
    const anon = createRpcApiClient("http://x", "p1", null, rpc as never);
    expect(anon.getPreviewUrl("a.md")).toBe("http://x/api/projects/p1/preview/a.md");

    expect(client.getPreviewUrl("a b/c.svg", 7)).toBe("http://x/api/projects/p1/preview/__ticket/tkt-1/a%20b/c.svg?v=7");
    expect(client.getPreviewUrl("a/b.png", 0)).toBe("http://x/api/projects/p1/preview/__ticket/tkt-1/a/b.png?v=0");

    rpc.respond("attachments.delete", ok());
    await client.deleteAttachment("att.png");
    expect(rpc.calls.at(-1)).toEqual({
      method: "attachments.delete",
      params: { projectId: "p1", path: "att.png" },
    });

    rpc.respond("images.export", ok());
    await expect(client.exportImage(".spherse/generated-images/a.png", "/tmp/a.png")).resolves.toEqual(ok());
    expect(rpc.calls.at(-1)).toEqual({
      method: "images.export",
      params: { projectId: "p1", src: ".spherse/generated-images/a.png", dest: "/tmp/a.png" },
    });
  });

  describe("attachments over the resource plane", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("URL-encodes special characters in the scoped preview ticket", () => {
      const client = createRpcApiClient(
        "http://localhost:1234",
        "project-1",
        "master-tok",
        new FakeRpc() as never,
        () => "tkt+abc/x",
      );
      expect(client.getPreviewUrl("a/b.png")).toBe(
        "http://localhost:1234/api/projects/project-1/preview/__ticket/tkt%2Babc%2Fx/a/b.png",
      );
    });

    it("returns a stable preview URL without query when no version is provided", () => {
      const client = createRpcApiClient("http://localhost:1234", "project-1", null, new FakeRpc() as never);
      expect(client.getPreviewUrl("assets/icon.svg")).toBe(
        "http://localhost:1234/api/projects/project-1/preview/assets/icon.svg",
      );
    });

    it("uploads an image via multipart POST and parses the response", async () => {
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
        type: "image",
        path: ".spherse/attachments/1-abc.png",
        mimeType: "image/png",
        width: 100,
        height: 50,
        bytes: 12,
      }));
      vi.stubGlobal("fetch", fetchMock);
      const client = createRpcApiClient("http://localhost:1234", "p1", null, new FakeRpc() as never);

      const result = await client.uploadAttachedImage(new Blob([new Uint8Array(8)]), { width: 100, height: 50 });

      expect(result).toEqual({
        type: "image",
        path: ".spherse/attachments/1-abc.png",
        mimeType: "image/png",
        width: 100,
        height: 50,
        bytes: 12,
      });
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("http://localhost:1234/api/projects/p1/attachments");
      expect(init.method).toBe("POST");
      expect(init.body).toBeInstanceOf(FormData);
      const headers = (init.headers ?? {}) as Record<string, string>;
      expect(headers["Content-Type"]).toBeUndefined();
      const form = init.body as FormData;
      expect(form.get("file")).toBeInstanceOf(Blob);
      expect(form.get("width")).toBe("100");
      expect(form.get("height")).toBe("50");
    });

    it("omits width/height form fields when meta is not provided", async () => {
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
        type: "image",
        path: ".spherse/attachments/2.png",
        mimeType: "image/png",
        bytes: 4,
      }));
      vi.stubGlobal("fetch", fetchMock);
      const client = createRpcApiClient("http://localhost:1234", "p1", null, new FakeRpc() as never);

      const result = await client.uploadAttachedImage(new Blob([new Uint8Array(4)]));

      const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
      const form = init.body as FormData;
      expect(form.get("width")).toBeNull();
      expect(form.get("height")).toBeNull();
      expect(result.width).toBeUndefined();
      expect(result.height).toBeUndefined();
    });

    it("injects the Authorization header on the multipart upload", async () => {
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
        type: "image",
        path: ".spherse/attachments/3.png",
        mimeType: "image/png",
        bytes: 4,
      }));
      vi.stubGlobal("fetch", fetchMock);
      const client = createRpcApiClient("http://localhost:1234", "p1", "tok-abc", new FakeRpc() as never);

      await client.uploadAttachedImage(new Blob([new Uint8Array(4)]));

      const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
      const headers = (init.headers ?? {}) as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer tok-abc");
    });

    it("deletes an attachment via RPC across all hosts", async () => {
      const rpc = new FakeRpc();
      rpc.respond("attachments.delete", { ok: true });
      const client = createRpcApiClient("http://localhost:1234", "p1", null, rpc as never);

      await client.deleteAttachment(".spherse/attachments/x.png");

      expect(rpc.calls).toEqual([
        { method: "attachments.delete", params: { projectId: "p1", path: ".spherse/attachments/x.png" } },
      ]);
    });

    it("uploads a file via HTTP multipart POST and forwards error code on failure", async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        jsonResponse({ path: "docs/a.txt", bytes: 5, renamed: false }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const client = createRpcApiClient("http://localhost:1234", "p1", "tok-1", new FakeRpc() as never);
      const file = new File(["hello"], "a.txt", { type: "text/plain" });

      await expect(client.uploadFile("docs", file)).resolves.toEqual({
        path: "docs/a.txt",
        bytes: 5,
        renamed: false,
      });
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("http://localhost:1234/api/projects/p1/upload/docs");
      expect(init.method).toBe("POST");
      expect(init.body).toBeInstanceOf(FormData);
      expect((init.body as FormData).get("file")).toBeInstanceOf(File);

      fetchMock.mockResolvedValueOnce(
        jsonResponse({ path: "docs/sub dir/a.txt", bytes: 5, renamed: false }),
      );
      await client.uploadFile("/docs/sub dir/", file);
      expect(fetchMock.mock.calls[1]?.[0]).toBe(
        "http://localhost:1234/api/projects/p1/upload/docs/sub%20dir",
      );

      fetchMock.mockResolvedValueOnce(
        jsonResponse({ error: "File too large", code: UPLOAD_ERROR_CODES.FILE_TOO_LARGE }, { status: 400 }),
      );
      const tooLarge = await client.uploadFile("docs", file).catch((err: unknown) => err);
      expect(tooLarge).toBeInstanceOf(ApiError);
      expect(tooLarge).toMatchObject({
        status: 400,
        message: "File too large",
        code: UPLOAD_ERROR_CODES.FILE_TOO_LARGE,
      });

      fetchMock.mockResolvedValueOnce(jsonResponse(null, { status: 502 }));
      const nullBody = await client.uploadFile("docs", file).catch((err: unknown) => err);
      expect(nullBody).toBeInstanceOf(ApiError);
      expect(nullBody).toMatchObject({ status: 502, message: "request failed" });
    });
  });

  it("maps rpc error codes to http statuses and preserves error data.code", async () => {
    const rpc = new FakeRpc();
    const client = createRpcApiClient("http://x", "p1", null, rpc as never);
    const cases: Array<[code: number, status: number]> = [
      [RpcErrorCode.AppNotFound, 404],
      [RpcErrorCode.AppAccessDenied, 403],
      [RpcErrorCode.AppInvalidState, 409],
      [RpcErrorCode.InvalidParams, 400],
      [RpcErrorCode.MethodNotFound, 500],
      [RpcErrorCode.InternalError, 500],
    ];
    for (const [code, status] of cases) {
      rpc.call = vi.fn(async () => {
        throw new RpcCallError("Session not found", code);
      });
      const error = await client.getAgent("a1").catch((err: unknown) => err);
      expect(error, `code ${code}`).toBeInstanceOf(ApiError);
      expect(error, `code ${code}`).toMatchObject({ status, message: "Session not found" });
    }

    rpc.call = vi.fn(async () => {
      throw new RpcCallError("Not found", RpcErrorCode.AppNotFound, { code: CONTENT_ERROR_CODES.FILE_NOT_FOUND });
    });
    const notFoundErr = await client.readContent("missing.md").catch((err: unknown) => err);
    expect(notFoundErr).toBeInstanceOf(ApiError);
    expect(notFoundErr).toMatchObject({ status: 404, code: CONTENT_ERROR_CODES.FILE_NOT_FOUND });

    const dataCases: Array<[code: number, dataCode: string, status: number]> = [
      [RpcErrorCode.AppInvalidState, "version_conflict", 409],
      [RpcErrorCode.AppNotFound, "unknown_entry", 404],
      [RpcErrorCode.AppAccessDenied, "forbidden_key", 403],
      [RpcErrorCode.InvalidParams, "validation_failed", 400],
    ];
    for (const [code, dataCode, status] of dataCases) {
      rpc.call = vi.fn(async () => {
        throw new RpcCallError("data failure", code, { code: dataCode });
      });
      const dataErr = await client.dataMutate({ file: "board.data.json", name: "add" }).catch((err: unknown) => err);
      expect(dataErr, dataCode).toBeInstanceOf(ApiError);
      expect(dataErr, dataCode).toMatchObject({ status, code: dataCode, rpcCode: code });
    }
  });

  it("forwards floating panel RPC methods and propagates getFloatingPanelSettings errors", async () => {
    const rpc = new FakeRpc();
    const client = createRpcApiClient("http://x", "p1", null, rpc as never);

    rpc.respond("settings.getFloatingPanels", {
      ok: true,
      panels: [{ id: "fp1", path: "widgets/clock.html", name: "Clock" }],
    });
    await expect(client.getFloatingPanelSettings()).resolves.toEqual({
      ok: true,
      panels: [{ id: "fp1", path: "widgets/clock.html", name: "Clock" }],
    });

    rpc.respond("settings.addFloatingPanel", {
      ok: true,
      panel: { id: "fp2", path: "widgets/notes.html" },
      panels: [
        { id: "fp1", path: "widgets/clock.html", name: "Clock" },
        { id: "fp2", path: "widgets/notes.html" },
      ],
    });
    await client.addFloatingPanel({ path: "widgets/notes.html" });
    expect(rpc.lastOf("settings.addFloatingPanel")?.params).toEqual({
      projectId: "p1",
      path: "widgets/notes.html",
    });

    rpc.respond("settings.updateFloatingPanel", {
      ok: true,
      panel: { id: "fp2", path: "widgets/notes.html", hidden: true },
      panels: [{ id: "fp2", path: "widgets/notes.html", hidden: true }],
    });
    await client.updateFloatingPanel("fp2", { hidden: true, name: null });
    expect(rpc.lastOf("settings.updateFloatingPanel")?.params).toEqual({
      projectId: "p1",
      id: "fp2",
      name: null,
      hidden: true,
    });

    rpc.respond("settings.removeFloatingPanel", {
      ok: true,
      removed: { id: "fp2", path: "widgets/notes.html" },
      panels: [],
    });
    await client.removeFloatingPanel("fp2");
    expect(rpc.lastOf("settings.removeFloatingPanel")?.params).toEqual({
      projectId: "p1",
      id: "fp2",
    });

    rpc.call = vi.fn(async () => {
      throw new RpcCallError("Disconnected", RpcErrorCode.InternalError);
    });
    await expect(client.getFloatingPanelSettings()).rejects.toBeInstanceOf(ApiError);
  });

  describe("local runtime RPC upload & attachments", () => {
    afterEach(() => {
      setLocalRuntimeTransportFactory(null);
      vi.unstubAllGlobals();
    });

    it("routes uploadFile, uploadAttachedImage, and deleteAttachment over RPC and maps errors to ApiError", async () => {
      setLocalRuntimeTransportFactory(() => ({}) as never);
      const rpc = new FakeRpc();
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const client = createRpcApiClient(window.location.origin, "p1", null, rpc as never);

      const file = new File(["hello"], "notes.txt", { type: "text/plain" });
      rpc.respond("content.upload", { path: "docs/notes.txt", bytes: 5, renamed: false });
      await expect(client.uploadFile("docs", file)).resolves.toEqual({
        path: "docs/notes.txt",
        bytes: 5,
        renamed: false,
      });
      expect(rpc.lastOf("content.upload")?.params).toEqual({
        projectId: "p1",
        dirPath: "docs",
        file,
        filename: "notes.txt",
      });

      rpc.respond("content.upload", { path: "notes.txt", bytes: 5, renamed: false });
      await client.uploadFile("", file);
      expect(rpc.lastOf("content.upload")?.params).toEqual({
        projectId: "p1",
        file,
        filename: "notes.txt",
      });

      const blob = new Blob([new Uint8Array(4)], { type: "image/jpeg" });
      rpc.respond("attachments.upload", {
        type: "image",
        path: ".spherse/attachments/1-a.jpg",
        mimeType: "image/jpeg",
        width: 10,
        height: 20,
        bytes: 4,
      });
      await expect(client.uploadAttachedImage(blob, { width: 10, height: 20 })).resolves.toMatchObject({
        path: ".spherse/attachments/1-a.jpg",
      });

      rpc.respond("attachments.delete", { ok: true });
      await expect(client.deleteAttachment(".spherse/attachments/1-a.jpg")).resolves.toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();

      rpc.call = vi.fn(async () => {
        throw new RpcCallError("File too large (max 20 MB)", RpcErrorCode.InvalidParams, {
          code: UPLOAD_ERROR_CODES.FILE_TOO_LARGE,
        });
      });
      const uploadErr = await client.uploadFile("", file).catch((err: unknown) => err);
      expect(uploadErr).toBeInstanceOf(ApiError);
      expect(uploadErr).toMatchObject({
        status: 400,
        message: "File too large (max 20 MB)",
        code: UPLOAD_ERROR_CODES.FILE_TOO_LARGE,
      });

      const attachErr = await client.uploadAttachedImage(blob).catch((err: unknown) => err);
      expect(attachErr).toBeInstanceOf(ApiError);
      expect(attachErr).toMatchObject({ status: 400 });

      const deleteErr = await client.deleteAttachment(".spherse/attachments/1-a.jpg").catch((err: unknown) => err);
      expect(deleteErr).toBeInstanceOf(ApiError);
      expect(deleteErr).toMatchObject({ status: 400 });
    });
  });

  it("maps global methods", async () => {
    const rpc = new FakeRpc();
    rpc.respond("connection.info", {
      serverVersion: "0.1.0",
      authRequired: true,
      apiVersion: "1",
      appVersion: null,
    });
    rpc.respond("connection.capabilities", {
      app: ["connection.capabilities", "marketplace.prompts"],
      projects: [{ projectId: "p1", methods: ["triggers.listProject"] }],
    });
    rpc.respond("marketplace.prompts", {
      schemaVersion: 1,
      generatedAt: "2026-01-01",
      language: "en-us",
      prompts: [],
    });
    rpc.respond("marketplace.installProject", { projectRoot: "/tmp/x" });
    const client = createRpcGlobalApiClient("http://x", null, rpc as never);

    await client.getConnectionInfo();
    expect(rpc.lastOf("connection.info")?.params).toEqual({});

    const capabilities = await client.getConnectionCapabilities();
    expect(rpc.lastOf("connection.capabilities")?.params).toEqual({});
    expect(capabilities).toEqual({
      app: ["connection.capabilities", "marketplace.prompts"],
      projects: [{ projectId: "p1", methods: ["triggers.listProject"] }],
    });

    await client.listMarketplacePrompts("en-us");
    expect(rpc.lastOf("marketplace.prompts")?.params).toEqual({ language: "en-us" });

    await client.installMarketplaceProject({ name: "n", version: "1", destDir: "/tmp/x" });
    expect(rpc.lastOf("marketplace.installProject")?.params).toEqual({
      name: "n",
      version: "1",
      destDir: "/tmp/x",
    });
  });

  it("rejects invalid connection.capabilities payloads via contract schema", async () => {
    const rpc = new FakeRpc();
    rpc.respond("connection.capabilities", { app: "not-an-array", projects: [] });
    const client = createRpcGlobalApiClient("http://x", null, rpc as never);

    await expect(client.getConnectionCapabilities()).rejects.toThrow();
  });

  it("preserves RpcCallError code on ApiError.rpcCode", async () => {
    const rpc = {
      call: vi.fn().mockRejectedValue(new RpcCallError("Method not found", RpcErrorCode.MethodNotFound)),
    };
    const client = createRpcGlobalApiClient("http://x", null, rpc as never);

    await expect(client.getConnectionCapabilities()).rejects.toMatchObject({
      name: "Error",
      status: 500,
      rpcCode: RpcErrorCode.MethodNotFound,
    });
    try {
      await client.getConnectionCapabilities();
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).rpcCode).toBe(RpcErrorCode.MethodNotFound);
    }
  });
});
