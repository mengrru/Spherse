import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "../worker/polyfills.js";
import {
  busScope,
  chatScope,
  GLOBAL_BUS_PROJECT_ID,
  RpcErrorCode,
  rpcMethodSchemas,
  type ConnectionCapabilitiesResponse,
  type RpcClientFrame,
  type RpcEventFrame,
  type RpcServerFrame,
} from "@spherse/contracts";
import { RpcClient } from "@spherse/rpc";
import type { RpcLogger } from "@spherse/rpc/host";
import { BrowserRpcApp } from "../worker/rpc-app.js";
import { MessagePortTransport, unwrapRpcServerFrame } from "./worker-rpc-test-support.js";

const AGENT_PROFILE = `---
name: Fresh Agent
tools:
  - read_file
---

Agent created by the browser rpc tests.`;

class RawPort {
  private nextId = 0;
  private readonly waiters = new Map<number, (frame: RpcServerFrame) => void>();

  constructor(private readonly port: MessagePort) {
    port.onmessage = (ev: MessageEvent) => {
      const frame = unwrapRpcServerFrame(ev.data);
      if (!frame) return;
      if (frame.type !== "result" && frame.type !== "snapshot") return;
      const waiter = this.waiters.get(frame.id);
      this.waiters.delete(frame.id);
      waiter?.(frame);
    };
  }

  request(build: (id: number) => RpcClientFrame): Promise<RpcServerFrame> {
    const id = (this.nextId += 1);
    return new Promise((resolve) => {
      this.waiters.set(id, resolve);
      this.port.postMessage({ ch: "rpc", frame: build(id) });
    });
  }
}

function attachRawPort(app: BrowserRpcApp): RawPort {
  const channel = new MessageChannel();
  app.attachPort(channel.port1);
  return new RawPort(channel.port2);
}

function recordingLogger() {
  const entries: Array<{ obj: unknown; msg?: string }> = [];
  const record = (obj: unknown, msg?: string): void => {
    entries.push({ obj, msg });
  };
  const logger: RpcLogger = { debug: () => {}, info: record, warn: record, error: record };
  return { logger, entries };
}

async function wipeOpfs(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  for (const name of ["spherse-registry.json", "spherse-model-settings.json", "projects"]) {
    try {
      await root.removeEntry(name, { recursive: true });
    } catch (err) {
      void err;
    }
  }
}

async function connect(app: BrowserRpcApp): Promise<RpcClient> {
  const channel = new MessageChannel();
  app.attachPort(channel.port1);
  const client = new RpcClient(new MessagePortTransport(channel.port2));
  await client.connect();
  return client;
}

describe("browser worker rpc", () => {
  let app: BrowserRpcApp;
  let client: RpcClient;
  let projectId: string;

  beforeAll(async () => {
    await wipeOpfs();
    app = await BrowserRpcApp.create({ appVersion: "test" });
    client = await connect(app);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    client.dispose();
    await app.registry.removeAll();
    await wipeOpfs();
  });

  it("answers connection.info", async () => {
    const info = await client.call<{ serverVersion: string; authRequired: boolean; appVersion: string | null }>(
      "connection.info",
    );
    expect(info.serverVersion).toBeTypeOf("string");
    expect(info.authRequired).toBe(false);
    expect(info.appVersion).toBe("test");
  });

  it("creates a project and lists it", async () => {
    projectId = await app.registry.create("demo");
    expect(projectId).toBeTypeOf("string");
    const projects = await client.call<Array<{ id: string; name: string }>>("connection.projects");
    const demo = projects.find((entry) => entry.id === projectId);
    expect(demo?.name).toBe("demo");
  });

  it("resolves project records that carry the handle and the project-level method table", () => {
    const record = app.registry.get(projectId)!;

    expect(record.projectId).toBe(projectId);
    expect(record.handle.project.projectId).toBe(projectId);
    expect(record.handle.project.rootPath).toBe("/projects/demo");
    expect([...record.rpc.methods.keys()].sort()).toEqual([...app.projectMethods.keys()].sort());
    expect([...record.rpc.channels.keys()].sort()).toEqual(["agent", "fs-watch", "session", "trigger"]);
    expect(app.registry.list()).toEqual([projectId]);
    expect(app.registry.has(projectId)).toBe(true);
    expect(app.registry.getInfo(projectId)).toEqual({
      id: projectId,
      name: "demo",
      rootPath: "/projects/demo",
      lastOpened: expect.any(String),
    });

    expect(app.registry.get("missing-project")).toBeUndefined();
    expect(app.registry.has("missing-project")).toBe(false);
    expect(app.registry.getInfo("missing-project")).toBeUndefined();
  });

  it("renames a project via settings.updateBasicInfo and syncs registry, connection.projects, and export filename", async () => {
    try {
      const initial = await client.call<{ ok: boolean; name: string }>("settings.getBasicInfo", {
        projectId,
      });
      expect(initial).toEqual({ ok: true, name: "demo" });

      const updated = await client.call<{ ok: boolean; name: string }>("settings.updateBasicInfo", {
        projectId,
        name: "  我的新空间  ",
      });
      expect(updated).toEqual({ ok: true, name: "我的新空间" });

      const list = await client.call<Array<{ id: string; name: string }>>("connection.projects");
      expect(list.find((entry) => entry.id === projectId)?.name).toBe("我的新空间");

      const info = await client.call<{ id: string; name: string }>("connection.projectInfo", {
        projectId,
      });
      expect(info.name).toBe("我的新空间");

      const exported = await app.exportProjectZip(projectId, { mode: "full" });
      expect(exported.filename).toBe("spherse空间备份-我的新空间.zip");
    } finally {
      await client.call("settings.updateBasicInfo", { projectId, name: "demo" });
    }
  });

  it("answers connection.capabilities with the host-level methods and the live project tables", async () => {
    const capabilities = await client.call<ConnectionCapabilitiesResponse>("connection.capabilities");

    expect(capabilities.app).toEqual([...app.appRpc.methods.keys()]);
    expect(capabilities.app).toEqual(expect.arrayContaining(["connection.capabilities", "browser.createProject", "chat.send"]));
    expect(capabilities.projects).toEqual([
      { projectId, methods: [...app.registry.get(projectId)!.rpc.methods.keys()] },
    ]);
    expect(capabilities.projects[0].methods).toEqual(
      expect.arrayContaining(["agents.list", "attachments.upload", "content.upload", "skills.create", "triggers.list"]),
    );
    expect(capabilities.projects[0].methods).toHaveLength(69);
    expect(capabilities.projects[0].methods).not.toContain("agents.getMcp");
    expect(capabilities.projects[0].methods).not.toContain("agents.updateMcp");
    for (const method of capabilities.projects[0].methods) {
      expect(capabilities.app, method).not.toContain(method);
    }

    const secondId = await app.registry.create("capabilities");
    try {
      const grown = await client.call<ConnectionCapabilitiesResponse>("connection.capabilities");
      expect(grown.projects.map((project) => project.projectId).sort()).toEqual([projectId, secondId].sort());
      expect(grown.projects.find((project) => project.projectId === secondId)!.methods).toHaveLength(69);
    } finally {
      await app.registry.remove(secondId);
    }
    expect((await client.call<ConnectionCapabilitiesResponse>("connection.capabilities")).projects).toHaveLength(1);
    expect(app.registry.list()).toEqual([projectId]);
  });

  it("creates a session through the real OPFS JSONL session store", async () => {
    const agents = await client.call<Array<{ id: string; name: string }>>("agents.list", {
      projectId,
    });
    expect(agents.length).toBeGreaterThan(0);
    const agentId = agents[0].id;
    const created = await client.call<{ sessionId: string }>("sessions.create", {
      projectId,
      agentId,
      title: "hello browser",
    });
    expect(created.sessionId).toBeTypeOf("string");
    const renamed = await client.call<{ id: string; title?: string }>("sessions.rename", {
      projectId,
      agentId,
      sessionId: created.sessionId,
      title: "renamed session",
    });
    expect(renamed.title).toBe("renamed session");
    const events = await client.call<{ events: unknown[] }>("debug.sessionEvents", {
      projectId,
      agentId,
      sessionId: created.sessionId,
    });
    expect(Array.isArray(events.events)).toBe(true);
    const record = app.registry.get(projectId)!;
    const relAgentDir = record.handle.agents.get(agentId)!.getRelAgentDir();
    const meta = JSON.parse(
      await record.handle.project.fsPort.readFile(`${relAgentDir}/sessions/${created.sessionId}/meta.json`),
    ) as { title?: string };
    expect(meta.title).toBe("renamed session");
  });

  it("saves and reads content through the real opfs port", async () => {
    await client.call("content.save", {
      projectId,
      path: "notes/hello.md",
      content: "# hello from browser",
    });
    const read = await client.call<{ content: string; binary: boolean; path: string }>("content.read", {
      projectId,
      path: "notes/hello.md",
    });
    expect(read.content).toBe("# hello from browser");
    expect(read.binary).toBe(false);
    const tree = await client.call<string[]>("content.fileTree", { projectId });
    expect(tree).toContain("notes/hello.md");
  });

  it("uploads an attachment and reads it back as binary", async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const blob = new Blob([pngBytes], { type: "image/png" });
    const uploaded = await client.call<{ type: string; path: string; width?: number; height?: number; bytes: number }>(
      "attachments.upload",
      {
        projectId,
        file: blob,
        width: 4,
        height: 4,
      },
    );
    expect(uploaded.type).toBe("image");
    expect(uploaded.path).toMatch(/^\.spherse\/attachments\/\d+-[0-9a-f]{8}\.png$/);
    expect(uploaded.bytes).toBe(pngBytes.byteLength);
    expect(uploaded.width).toBe(4);
    const read = await client.call<{ content: string; binary: boolean }>("content.read", {
      projectId,
      path: uploaded.path,
    });
    expect(read.binary).toBe(true);
    expect(read.content).toBe("");
    await client.call("attachments.delete", { projectId, path: uploaded.path });
    const stat = await client
      .call("content.stat", { projectId, path: uploaded.path })
      .catch((err) => err);
    expect(stat).toBeInstanceOf(Error);
  });

  it("rejects uploads with unsupported media types", async () => {
    const blob = new Blob(["plain"], { type: "text/plain" });
    await expect(
      client.call("attachments.upload", { projectId, file: blob }),
    ).rejects.toThrow("Unsupported media type");
  });

  it("uploads general files via content.upload, emits fs-watch events, deduplicates, and enforces 20 MB cap", async () => {
    const scope = busScope(projectId, "fs-watch");
    const watchEvents: RpcEventFrame[] = [];
    const removeWatch = client.onEvent(scope, (event) => watchEvents.push(event));
    await client.subscribe(scope);
    try {
      await client.call("content.mkdir", { projectId, path: "uploads" });
      watchEvents.length = 0;

      const file1 = new File(["hello from browser upload"], "report.txt", { type: "text/plain" });
      const first = await client.call<{ path: string; bytes: number; renamed: boolean }>("content.upload", {
        projectId,
        dirPath: "uploads",
        file: file1,
        filename: file1.name,
      });
      expect(first).toEqual({
        path: "uploads/report.txt",
        bytes: file1.size,
        renamed: false,
      });

      const file2 = new File(["second version"], "REPORT.txt", { type: "text/plain" });
      const second = await client.call<{ path: string; bytes: number; renamed: boolean }>("content.upload", {
        projectId,
        dirPath: "uploads",
        file: file2,
        filename: file2.name,
      });
      expect(second).toEqual({
        path: "uploads/REPORT (1).txt",
        bytes: file2.size,
        renamed: true,
      });

      const readBack = await client.call<{ content: string; binary: boolean }>("content.read", {
        projectId,
        path: "uploads/report.txt",
      });
      expect(readBack).toMatchObject({ content: "hello from browser upload", binary: false });

      await vi.waitFor(() => {
        expect(watchEvents.map((event) => event.payload)).toEqual([
          { eventType: "rename", path: "uploads/report.txt" },
          { eventType: "rename", path: "uploads/REPORT (1).txt" },
        ]);
      });

      const tooBig = new Blob([new Uint8Array(20 * 1024 * 1024 + 1)]);
      await expect(
        client.call("content.upload", { projectId, dirPath: "uploads", file: tooBig, filename: "huge.bin" }),
      ).rejects.toMatchObject({
        code: -32602,
        message: "File too large (max 20 MB)",
        data: { code: "file_too_large" },
      });
    } finally {
      client.unsubscribe(scope);
      removeWatch();
    }
  });

  it("reads and updates model settings", async () => {
    const initial = await client.call<{
      models: { text: { defaultModel: string; providers: Record<string, unknown> } };
      customProviders: unknown[];
    }>("settings.getModels");
    expect(initial.models.text.defaultModel).toBe("");
    const updated = await client.call<{
      models: { text: { defaultModel: string; providers: Record<string, { configured: boolean }> } };
    }>("settings.updateModels", {
      models: {
        text: { defaultModel: "openai/gpt-4o", providers: { openai: { apiKey: "sk-test" } } },
        image: { defaultModel: "", providers: {} },
      },
    });
    expect(updated.models.text.defaultModel).toBe("openai/gpt-4o");
    expect(updated.models.text.providers.openai).toEqual({ configured: true });
    const reread = await client.call<{ models: { text: { defaultModel: string } } }>(
      "settings.getModels",
    );
    expect(reread.models.text.defaultModel).toBe("openai/gpt-4o");
    const { ModelCatalog } = await import("@spherse/core");
    const probe = new ModelCatalog();
    probe.setProviderApiKeys({ deepseek: "sk-browser-test" });
    expect(await probe.getChatModels().checkAuth("deepseek")).toMatchObject({ type: "api_key" });
  });

  it("serves text and image provider catalogs from the host models service", async () => {
    const text = await client.call<Record<string, { models: unknown[] }>>("settings.supportedProviders");
    expect(Object.keys(text)).toEqual(expect.arrayContaining(["openai", "deepseek"]));
    expect(text.openai.models.length).toBeGreaterThan(0);
    const image = await client.call<Record<string, { models: unknown[] }>>("settings.imageProviders");
    expect(Object.keys(image).sort()).toEqual(["google", "openai", "openrouter", "seedream", "zhipu"]);
    expect(image.openai.models.length).toBeGreaterThan(0);
  });

  it("reads project theme and file entries via fs port", async () => {
    const theme = await client.call<{ ok: boolean; content: string }>("settings.getTheme", {
      projectId,
    });
    expect(theme.ok).toBe(true);
    const entries = await client.call<Array<{ name: string; type: string }>>("content.list", {
      projectId,
    });
    expect(entries).toContainEqual({ name: ".spherse", type: "directory" });
    expect(entries).toContainEqual({ name: "notes", type: "directory" });
  });

  it("forwards core events on the shared agent and session bus channels", async () => {
    const agents = await client.call<Array<{ id: string }>>("agents.list", { projectId });
    const agentId = agents[0].id;
    const sessionScope = busScope(projectId, "session");
    const agentScope = busScope(projectId, "agent");
    const sessionEvents: RpcEventFrame[] = [];
    const agentEvents: RpcEventFrame[] = [];
    client.onEvent(sessionScope, (event) => sessionEvents.push(event));
    client.onEvent(agentScope, (event) => agentEvents.push(event));
    await client.subscribe(sessionScope);
    await client.subscribe(agentScope);

    const created = await client.call<{ sessionId: string }>("sessions.create", {
      projectId,
      agentId,
      title: "observed",
    });
    await client.call("sessions.rename", { projectId, agentId, sessionId: created.sessionId, title: "renamed" });
    await client.call("sessions.delete", { projectId, agentId, sessionId: created.sessionId });
    const fresh = await client.call<{ id: string }>("agents.create", {
      projectId,
      slugBase: "observed-agent",
      content: AGENT_PROFILE,
    });

    await vi.waitFor(() => {
      expect(sessionEvents.map((event) => event.event)).toEqual(["session_updated", "session_updated", "session_updated"]);
      expect(agentEvents.map((event) => event.event)).toEqual(["agent_updated"]);
    });
    expect(sessionEvents.map((event) => event.payload)).toEqual([
      { agentId, sessionId: created.sessionId, action: "created" },
      { agentId, sessionId: created.sessionId, action: "updated" },
      { agentId, sessionId: created.sessionId, action: "deleted" },
    ]);
    expect(agentEvents[0].payload).toEqual({ agentId: fresh.id, action: "created" });
    client.unsubscribe(sessionScope);
    client.unsubscribe(agentScope);
  });

  it("publishes fs-watch bus events on OPFS mutations, filters .spdata.tmp, and broadcasts across ports", async () => {
    const scope = busScope(projectId, "fs-watch");
    const eventsA: RpcEventFrame[] = [];
    const removeA = client.onEvent(scope, (event) => eventsA.push(event));
    await client.subscribe(scope);

    const peerChannel = new MessageChannel();
    app.attachPort(peerChannel.port1);
    const peerTransport = new MessagePortTransport(peerChannel.port2);
    const peerClient = new RpcClient(peerTransport);
    await peerClient.connect();
    const eventsB: RpcEventFrame[] = [];
    const removeB = peerClient.onEvent(scope, (event) => eventsB.push(event));
    await peerClient.subscribe(scope);

    await client.call("content.save", { projectId, path: "docs/live.md", content: "v1" });
    await client.call("content.save", { projectId, path: "docs/live.md", content: "v2" });
    await client.call("content.mkdir", { projectId, path: "docs/folder" });
    await client.call("content.rename", { projectId, path: "docs/live.md", to: "docs/renamed.md" });
    await client.call("content.delete", { projectId, path: "docs/renamed.md" });
    await client.call("settings.updateTheme", { projectId, content: ":root { --accent: red; }" });
    await client.call("data.rawSet", { projectId, file: "docs/app.data.json", key: "count", value: 1 });

    const expectedPayloads = [
      { eventType: "rename", path: "docs" },
      { eventType: "rename", path: "docs/live.md" },
      { eventType: "change", path: "docs/live.md" },
      { eventType: "rename", path: "docs/folder" },
      { eventType: "rename", path: "docs/live.md" },
      { eventType: "rename", path: "docs/renamed.md" },
      { eventType: "rename", path: "docs/renamed.md" },
      { eventType: "rename", path: ".spherse/theme.css" },
      { eventType: "rename", path: "docs/app.data.json" },
    ];

    await vi.waitFor(() => {
      expect(eventsA.map((event) => event.payload)).toEqual(expectedPayloads);
      expect(eventsB.map((event) => event.payload)).toEqual(expectedPayloads);
    });
    expect(eventsA.every((event) => event.event === "change")).toBe(true);
    expect(eventsA.some((event) => String((event.payload as { path?: string }).path).includes(".spdata.tmp"))).toBe(false);

    peerTransport.send({ type: "close" });
    eventsA.length = 0;
    eventsB.length = 0;

    await client.call("content.save", { projectId, path: "docs/after-peer-close.md", content: "only-a" });
    await vi.waitFor(() => {
      expect(eventsA.map((event) => event.payload)).toEqual([{ eventType: "rename", path: "docs/after-peer-close.md" }]);
    });
    expect(eventsB).toEqual([]);

    removeB();
    peerClient.dispose();
    client.unsubscribe(scope);
    eventsA.length = 0;
    await client.call("content.save", { projectId, path: "docs/after-unsub.md", content: "silent" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(eventsA).toEqual([]);
    removeA();
  });

  it("propagates data.mutate ifVersion conflicts and conditional data.read over Worker RPC", async () => {
    await client.call("content.save", {
      projectId,
      path: "cas.data.json",
      content: JSON.stringify({
        $manifest: {
          version: 1,
          mutations: {
            addItem: { op: "append", path: "items", fields: { title: { type: "string", required: true } } },
          },
        },
        items: [],
      }),
    });

    const initial = await client.call<{ version: string }>("data.read", {
      projectId,
      file: "cas.data.json",
      path: "items",
    });
    const first = await client.call<{ version: string; result: { title: string } }>("data.mutate", {
      projectId,
      file: "cas.data.json",
      name: "addItem",
      args: { title: "one" },
      ifVersion: initial.version,
    });
    expect(first.result.title).toBe("one");

    await expect(
      client.call("data.mutate", {
        projectId,
        file: "cas.data.json",
        name: "addItem",
        args: { title: "stale" },
        ifVersion: initial.version,
      }),
    ).rejects.toMatchObject({
      code: RpcErrorCode.AppInvalidState,
      data: { code: "version_conflict", currentVersion: first.version },
    });

    const refreshed = await client.call<{ version: string; unchanged?: boolean; total?: number }>("data.read", {
      projectId,
      file: "cas.data.json",
      path: "items",
      ifVersion: initial.version,
    });
    expect(refreshed.unchanged).toBeUndefined();
    expect(refreshed.version).toBe(first.version);
    expect(refreshed.total).toBe(1);
  });

  it("serves preview resources and project zip exports over the Worker binary channel", async () => {
    await client.call("content.save", {
      projectId,
      path: "panel.html",
      content: "<html><head></head><body>ok</body></html>",
    });
    await client.call("content.save", {
      projectId,
      path: "notes/hello.css",
      content: "body { color: red; }",
    });

    const channel = new MessageChannel();
    app.attachPort(channel.port1);
    const sendBin = (payload: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const id = Math.floor(Math.random() * 1_000_000) + 1;
        const onMsg = (ev: MessageEvent) => {
          const data = ev.data as { ch?: unknown; id?: unknown } | undefined;
          if (data?.ch !== "bin" || data.id !== id) return;
          channel.port2.removeEventListener("message", onMsg);
          resolve(data as Record<string, unknown>);
        };
        channel.port2.addEventListener("message", onMsg);
        channel.port2.start();
        channel.port2.postMessage({ ...payload, ch: "bin", id });
      });

    const htmlRes = await sendBin({ op: "preview", projectId, relPath: "panel.html" });
    expect(htmlRes.ok).toBe(true);
    const htmlPreview = htmlRes.preview as { status: number; body: ArrayBuffer; headers: Record<string, string> };
    expect(htmlPreview.status).toBe(200);
    expect(new TextDecoder().decode(htmlPreview.body)).toContain("spherse-sdk.js");

    const etagRes = await sendBin({
      op: "preview",
      projectId,
      relPath: "notes/hello.css",
      options: { ifNoneMatch: (await app.readPreviewResource(projectId, "notes/hello.css")).headers.ETag },
    });
    expect((etagRes.preview as { status: number }).status).toBe(304);

    const rangeRes = await sendBin({
      op: "preview",
      projectId,
      relPath: "notes/hello.css",
      options: { range: "bytes=0-3" },
    });
    const rangePreview = rangeRes.preview as { status: number; body: ArrayBuffer };
    expect(rangePreview.status).toBe(206);
    expect(new TextDecoder().decode(rangePreview.body)).toBe("body");

    const missingRes = await sendBin({ op: "preview", projectId: "unknown-proj", relPath: "panel.html" });
    expect((missingRes.preview as { status: number }).status).toBe(404);

    const badEncRes = await sendBin({
      op: "preview",
      projectId,
      relPath: "%E0%A4%A",
      options: { urlEncoded: true },
    });
    expect((badEncRes.preview as { status: number }).status).toBe(400);

    const zipRes = await sendBin({ op: "export-zip", projectId });
    expect(zipRes.ok).toBe(true);
    const zip = zipRes.zip as { filename: string; body: ArrayBuffer };
    expect(zip.filename).toMatch(/\.zip$/);
    expect(zip.body.byteLength).toBeGreaterThan(0);

    channel.port2.close();
  });

  it("answers unsupported bus channels with -32000 and unknown projects with 100", async () => {
    const raw = attachRawPort(app);

    expect(
      await raw.request((id) => ({ type: "sub", id, scope: busScope(GLOBAL_BUS_PROJECT_ID, "debug") })),
    ).toMatchObject({ type: "result", ok: false, error: { code: -32000, message: "Unsupported bus channel: debug" } });
    expect(
      await raw.request((id) => ({ type: "sub", id, scope: `bus:${projectId}:nope` })),
    ).toMatchObject({
      type: "result",
      ok: false,
      error: { code: -32000, message: `Scope not supported: bus:${projectId}:nope` },
    });

    expect(
      await raw.request((id) => ({ type: "sub", id, scope: busScope("nobody", "session") })),
    ).toMatchObject({ type: "result", ok: false, error: { code: 100, message: "Unknown project: nobody" } });
    expect(
      await raw.request((id) => ({ type: "sub", id, scope: chatScope("nobody", "a1", "s1") })),
    ).toMatchObject({ type: "result", ok: false, error: { code: 100, message: "Unknown project" } });
    expect(
      await raw.request((id) => ({ type: "sub", id, scope: busScope(projectId, "trigger") })),
    ).toMatchObject({ type: "snapshot", events: [] });
    expect(await raw.request((id) => ({ type: "call", id, method: "agents.list", params: { projectId: "nobody" } }))).toMatchObject({
      type: "result",
      ok: false,
      error: { code: 100, message: "Unknown project: nobody" },
    });
    await expect(client.call("connection.projectInfo", { projectId: "nobody" })).rejects.toMatchObject({
      code: 100,
      message: "Unknown project",
    });
  });

  it("serves memory methods right after an agent is created", async () => {
    const created = await client.call<{ ok: boolean; id: string }>("agents.create", {
      projectId,
      slugBase: "fresh-memory",
      content: AGENT_PROFILE,
    });

    await expect(
      client.call("agents.listMemoryEntries", { projectId, id: created.id }),
    ).resolves.toEqual({ entries: [] });
    await expect(
      client.call("agents.getMemoryConfig", { projectId, id: created.id }),
    ).resolves.toEqual({ enabled: false, core: "", coreLimit: 4000 });
    await expect(
      client.call("agents.updateMemoryConfig", { projectId, id: created.id, core: "remember this" }),
    ).resolves.toMatchObject({ enabled: false, core: "remember this" });
    await expect(
      client.call("agents.updateMemoryEntry", { projectId, id: created.id, entryId: "missing", content: "late" }),
    ).rejects.toMatchObject({ code: 100 });
    await expect(
      client.call("agents.deleteMemoryEntry", { projectId, id: created.id, entryId: "missing" }),
    ).rejects.toMatchObject({ code: 100 });
    await expect(client.call("agents.listMemoryEntries", { projectId, id: created.id })).resolves.toEqual({
      entries: [],
    });
  });

  it("routes host-level methods that carry a projectId without resolving a project", async () => {
    await expect(client.call("browser.removeProject", { projectId: "nobody" })).resolves.toEqual({ ok: true });
    await expect(client.call("browser.deleteProject", { projectId: "nobody" })).resolves.toEqual({ ok: true });
    await expect(
      client.call("browser.createProject", { name: "demo", projectId: "nobody" }),
    ).resolves.toEqual({ projectId });
    expect(app.registry.list()).toEqual([projectId]);
  });

  it("serves only contract-mapped methods on two disjoint tiers", () => {
    const appLevel = [...app.appRpc.methods.keys()].sort();
    const projectLevel = [...app.projectMethods.keys()].sort();
    const record = app.registry.get(projectId)!;

    expect([...record.rpc.methods.keys()].sort()).toEqual(projectLevel);
    expect(appLevel.some((method) => projectLevel.includes(method))).toBe(false);
    for (const method of [...appLevel, ...projectLevel]) {
      expect(rpcMethodSchemas as Record<string, unknown>, `no contract map entry for ${method}`).toHaveProperty(method);
    }
    expect(appLevel).toEqual(
      expect.arrayContaining([
        "connection.info",
        "connection.projects",
        "connection.projectInfo",
        "connection.capabilities",
        "chat.send",
        "chat.retry",
        "settings.getModels",
        "settings.updateModels",
        "settings.supportedProviders",
        "settings.imageProviders",
        "skills.listMarketplace",
        "marketplace.projects",
        "marketplace.installProject",
        "marketplace.prompts",
        "browser.createProject",
        "browser.removeProject",
        "browser.deleteProject",
      ]),
    );
    expect(projectLevel).toEqual(
      expect.arrayContaining([
        "agents.list",
        "agents.listMemoryEntries",
        "attachments.upload",
        "attachments.delete",
        "content.read",
        "content.upload",
        "data.read",
        "debug.sessionEvents",
        "sessions.sendMessage",
        "settings.getTheme",
        "skills.create",
        "skills.list",
        "skills.installMarketplace",
        "triggers.list",
        "bus.emitTriggerEvent",
      ]),
    );
    for (const method of ["skills.create", "skills.list", "attachments.upload", "attachments.delete", "agents.list"]) {
      expect(appLevel, method).not.toContain(method);
    }
    for (const method of ["connection.info", "connection.projects", "chat.send", "settings.updateModels", "skills.listMarketplace", "browser.createProject", "browser.removeProject", "browser.deleteProject"]) {
      expect(projectLevel, method).not.toContain(method);
    }
    expect(app.appRpc.channels.size).toBe(0);
  });

  it("serves the whole contract map except server-only and gated MCP methods", async () => {
    const served = new Set([...app.appRpc.methods.keys(), ...app.projectMethods.keys()]);

    expect(served.size).toBe(85 + 6);
    expect(Object.keys(rpcMethodSchemas).filter((method) => !served.has(method)).sort()).toEqual([
      "agents.getMcp",
      "agents.updateMcp",
      "images.export",
      "skills.install",
    ]);
    expect(app.registry.get(projectId)!.handle.ctx.get("mcp")).toBeUndefined();
    await expect(client.call("agents.getMcp", { projectId, id: "a1" })).rejects.toMatchObject({
      code: -32601,
    });
  });

  it("persists projects across app restarts", async () => {
    const agents = await client.call<Array<{ id: string }>>("agents.list", { projectId });
    const created = await client.call<{ sessionId: string }>("sessions.create", {
      projectId,
      agentId: agents[0].id,
      title: "persisted",
    });
    await client.call("sessions.rename", {
      projectId,
      agentId: agents[0].id,
      sessionId: created.sessionId,
      title: "still here",
    });

    const runConfig = { defaultModel: "deepseek/deepseek-chat", sampling: { temperature: 0.4, topP: 0.8 }, thinkingLevel: "medium" };
    await client.call("settings.updateModels", {
      models: {
        text: { ...runConfig, providers: { deepseek: { apiKey: "sk-persist" } } },
        image: { defaultModel: "", providers: {} },
      },
    });

    const app2 = await BrowserRpcApp.create({ appVersion: "test" });
    const client2 = await connect(app2);
    try {
      const replayed = await client2.call<{
        models: { text: { defaultModel: string; providers: Record<string, { configured: boolean }> } };
      }>("settings.getModels");
      expect(replayed.models.text.defaultModel).toBe("deepseek/deepseek-chat");
      expect(replayed.models.text.providers.deepseek).toEqual({ configured: true });
      const projects = await client2.call<Array<{ id: string; name: string }>>("connection.projects");
      const demo = projects.find((entry) => entry.name === "demo");
      expect(demo).toBeDefined();
      expect(app2.registry.get(demo!.id)!.handle.sessions.runConfig.current()).toEqual(runConfig);
      const warmedAgents = await client2.call<Array<{ id: string }>>("agents.list", {
        projectId: demo!.id,
      });
      expect(warmedAgents.length).toBeGreaterThan(0);
      const reopenedId = await app2.registry.create("demo");
      expect(reopenedId).toBe(demo!.id);
      const sessions = await client2.call<{ sessions: Array<{ id: string; title?: string }> }>(
        "sessions.listProject",
        {
          projectId: reopenedId,
          perPage: 50,
        },
      );
      const persisted = sessions.sessions.find((entry) => entry.id === created.sessionId);
      expect(persisted?.title).toBe("still here");
    } finally {
      client2.dispose();
    }
  });

  it("fans model settings out to open projects and seeds new projects with them", async () => {
    const expected = { defaultModel: "openai/gpt-4o", sampling: { temperature: 0.25, topP: 0.9 }, thinkingLevel: "low" };
    await client.call("settings.updateModels", {
      models: {
        text: { ...expected, providers: { openai: { apiKey: "sk-test" } } },
        image: { defaultModel: "", providers: {} },
      },
    });

    expect(app.registry.get(projectId)!.handle.sessions.runConfig.current()).toEqual(expected);

    const secondId = await app.registry.create("run-config");
    try {
      expect(app.registry.get(secondId)!.handle.sessions.runConfig.current()).toEqual(expected);
    } finally {
      await app.registry.remove(secondId);
    }
    expect(app.registry.list()).toEqual([projectId]);
  });
});

describe("browser rpc project removal", () => {
  let app: BrowserRpcApp;
  let client: RpcClient;
  const logs = recordingLogger();

  beforeAll(async () => {
    await wipeOpfs();
    app = await BrowserRpcApp.create({ appVersion: "test", logger: logs.logger });
    client = await connect(app);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    client.dispose();
    await app.registry.removeAll();
    await wipeOpfs();
  });

  it("closes the chat channels of the removed project before disposing it", async () => {
    const { projectId } = await client.call<{ projectId: string }>("browser.createProject", { name: "ephemeral" });
    const record = app.registry.get(projectId)!;
    const sessions = record.handle.sessions;
    const [agent] = await client.call<Array<{ id: string }>>("agents.list", { projectId });
    const { sessionId } = await client.call<{ sessionId: string }>("sessions.create", {
      projectId,
      agentId: agent.id,
      title: "doomed",
    });
    const scope = chatScope(projectId, agent.id, sessionId);
    const events: RpcEventFrame[] = [];
    client.onEvent(scope, (event) => events.push(event));
    await client.subscribe(scope);
    await vi.waitFor(() => expect(events.map((event) => event.event)).toContain("session_ready"));
    const closeRuntime = vi.spyOn(app.hub, "closeRuntime");

    await expect(client.call("browser.removeProject", { projectId })).resolves.toEqual({ ok: true });

    expect(closeRuntime).toHaveBeenCalledTimes(1);
    expect(closeRuntime).toHaveBeenCalledWith(sessions);
    expect(
      logs.entries.some(
        ({ obj, msg }) =>
          msg === "chat channel closed" &&
          (obj as { sessionId?: string; reason?: string }).sessionId === sessionId &&
          (obj as { reason?: string }).reason === "runtime-closed",
      ),
    ).toBe(true);
    expect(() => app.hub.attach(sessions, agent.id, sessionId, () => {})).toThrow("Project runtime is not available");
    expect(app.registry.get(projectId)).toBeUndefined();
    expect(app.registry.list()).toEqual([]);
    expect(record.rpc.methods.size).toBe(0);
    expect(record.rpc.channels.size).toBe(0);
  });

  it("makes a removed project unreachable for calls, chat and bus on connections that subscribed to it", async () => {
    const { projectId } = await client.call<{ projectId: string }>("browser.createProject", { name: "ephemeral" });
    const [agent] = await client.call<Array<{ id: string }>>("agents.list", { projectId });
    const { sessionId } = await client.call<{ sessionId: string }>("sessions.create", {
      projectId,
      agentId: agent.id,
    });
    const chat = chatScope(projectId, agent.id, sessionId);
    await client.subscribe(chat);
    await client.subscribe(busScope(projectId, "session"));
    await client.subscribe(busScope(projectId, "fs-watch"));

    await client.call("browser.removeProject", { projectId });

    await expect(client.call("chat.send", { projectId, agentId: agent.id, sessionId, content: "late" })).rejects.toMatchObject({
      code: 102,
      message: `Chat channel for session "${sessionId}" is closed`,
    });
    await expect(client.call("agents.list", { projectId })).rejects.toMatchObject({ code: 100 });
    await expect(client.subscribe(chat)).rejects.toThrow("Unknown project");
    await expect(client.subscribe(busScope(projectId, "session"))).rejects.toThrow("Unknown project");
    await expect(client.subscribe(busScope(projectId, "fs-watch"))).rejects.toThrow("Unknown project");
  });

  it("keeps the project directory so the project can be reopened with its content", async () => {
    const { projectId } = await client.call<{ projectId: string }>("browser.createProject", { name: "ephemeral" });
    await client.call("content.save", { projectId, path: "notes/keep.md", content: "kept" });
    await client.call("browser.removeProject", { projectId });

    const reopened = await client.call<{ projectId: string }>("browser.createProject", { name: "ephemeral" });

    expect(reopened.projectId).toBe(projectId);
    await expect(client.call("content.read", { projectId, path: "notes/keep.md" })).resolves.toMatchObject({ content: "kept" });
    await expect(client.call("connection.projects")).resolves.toEqual([
      expect.objectContaining({ id: projectId, name: "ephemeral" }),
    ]);
  });

  it("deletes a project permanently from OPFS, closes active chat/bus subscriptions, and does not resurrect old content on recreate", async () => {
    const { projectId } = await client.call<{ projectId: string }>("browser.createProject", { name: "doomed-space" });
    await client.call("content.save", { projectId, path: "notes/gone.md", content: "erase me" });
    const [agent] = await client.call<Array<{ id: string }>>("agents.list", { projectId });
    const { sessionId } = await client.call<{ sessionId: string }>("sessions.create", {
      projectId,
      agentId: agent.id,
    });
    const chat = chatScope(projectId, agent.id, sessionId);
    await client.subscribe(chat);
    await client.subscribe(busScope(projectId, "fs-watch"));

    await expect(client.call("browser.deleteProject", { projectId })).resolves.toEqual({ ok: true });

    expect(app.registry.get(projectId)).toBeUndefined();
    const listedAfterDelete = await client.call<Array<{ id: string }>>("connection.projects");
    expect(listedAfterDelete.some((item) => item.id === projectId)).toBe(false);
    await expect(client.call("agents.list", { projectId })).rejects.toMatchObject({ code: 100 });
    await expect(client.subscribe(chat)).rejects.toThrow("Unknown project");

    const recreated = await client.call<{ projectId: string }>("browser.createProject", { name: "doomed-space" });
    expect(recreated.projectId).not.toBe(projectId);
    await expect(
      client.call("content.read", { projectId: recreated.projectId, path: "notes/gone.md" }),
    ).rejects.toThrow();
    await client.call("browser.deleteProject", { projectId: recreated.projectId });
  });
});
