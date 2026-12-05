import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "../worker/polyfills.js";
import { busScope, type RpcClientFrame, type RpcEventFrame, type RpcServerFrame } from "@spherse/contracts";
import { IdbMemoryStore, IdbSessionStore, type FsPort, type RpcTransport } from "@spherse/core";
import { RpcClient } from "@spherse/rpc";
import type { RpcLogger } from "@spherse/rpc/host";
import { BrowserRpcApp } from "../worker/rpc-app.js";
import { LazyMemoryStore, LazySessionStore } from "../worker/lazy-stores.js";

const AGENT_PROFILE = `---
name: Late Agent
tools:
  - read_file
---

Agent created by the browser rpc tests.`;

const STILL_LOADING = "project stores are still loading, opening the project anyway";
const TIMEOUT_ERROR = "project stores are still loading";

class MessagePortTransport implements RpcTransport {
  private readonly frameHandlers = new Set<(frame: RpcServerFrame) => void>();
  private readonly closedHandlers = new Set<() => void>();
  connected = false;

  constructor(private readonly port: MessagePort) {}

  async connect(): Promise<void> {
    if (!this.connected) {
      this.port.onmessage = (ev: MessageEvent) => {
        const raw = ev.data;
        if (typeof raw !== "string") return;
        let frame: RpcServerFrame;
        try {
          frame = JSON.parse(raw) as RpcServerFrame;
        } catch {
          return;
        }
        for (const handler of this.frameHandlers) handler(frame);
      };
      this.connected = true;
    }
  }

  send(frame: RpcClientFrame): void {
    this.port.postMessage(frame);
  }

  onFrame(handler: (frame: RpcServerFrame) => void): () => void {
    this.frameHandlers.add(handler);
    return () => this.frameHandlers.delete(handler);
  }

  onClosed(handler: () => void): () => void {
    this.closedHandlers.add(handler);
    return () => this.closedHandlers.delete(handler);
  }

  close(): void {
    this.port.close();
  }
}

function recordingLogger() {
  const entries: Array<{ obj: unknown; msg?: string }> = [];
  const record = (obj: unknown, msg?: string): void => {
    entries.push({ obj, msg });
  };
  const logger: RpcLogger = { debug: () => {}, info: record, warn: record, error: record };
  return { logger, entries };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function hangSessionDatabaseOpens(): void {
  const realOpen = IDBFactory.prototype.open;
  vi.spyOn(IDBFactory.prototype, "open").mockImplementation((name, version) => {
    if (!String(name).startsWith("spherse-sessions:")) return realOpen.call(indexedDB, name, version);
    return { onupgradeneeded: null, onsuccess: null, onerror: null } as unknown as IDBOpenDBRequest;
  });
}

describe("browser rpc store load timeout", () => {
  let app: BrowserRpcApp;
  let client: RpcClient;
  const logs = recordingLogger();

  beforeAll(async () => {
    await wipeOpfs();
    app = await BrowserRpcApp.create({ appVersion: "test", storeLoadTimeoutMs: 200, logger: logs.logger });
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

  it("answers -32603 for the stuck project's store-backed calls while everything else keeps working", async () => {
    const healthy = (await client.call<{ projectId: string }>("browser.createProject", { name: "healthy" })).projectId;
    const stuck = (await client.call<{ projectId: string }>("browser.createProject", { name: "stuck" })).projectId;
    hangSessionDatabaseOpens();
    const late = await client.call<{ id: string }>("agents.create", {
      projectId: stuck,
      slugBase: "late-agent",
      content: AGENT_PROFILE,
    });

    await expect(client.call("agents.list", { projectId: stuck })).rejects.toMatchObject({ code: -32603, message: TIMEOUT_ERROR });
    await expect(client.call("sessions.listByAgent", { projectId: stuck, agentId: late.id })).rejects.toMatchObject({
      code: -32603,
      message: TIMEOUT_ERROR,
    });
    await expect(client.call("chat.send", { projectId: stuck, agentId: late.id, sessionId: "none", content: "hi" })).rejects.toMatchObject({
      code: -32603,
      message: TIMEOUT_ERROR,
    });
    await expect(client.call("agents.list", { projectId: healthy })).resolves.toEqual([
      expect.objectContaining({ id: expect.any(String) }),
    ]);
    await expect(client.call("connection.info")).resolves.toBeInstanceOf(Object);
    await expect(client.call("connection.projectInfo", { projectId: stuck })).resolves.toMatchObject({ id: stuck });
  });

  it("still registers a project whose stores do not finish loading, and keeps it visible and removable", async () => {
    hangSessionDatabaseOpens();

    const { projectId } = await client.call<{ projectId: string }>("browser.createProject", { name: "slow" });

    await expect(client.call("connection.projects")).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: projectId, name: "slow" })]),
    );
    await expect(client.call("connection.projectInfo", { projectId })).resolves.toMatchObject({ id: projectId, name: "slow" });
    expect(logs.entries.some(({ obj, msg }) => msg === STILL_LOADING && (obj as { dirName?: string }).dirName === "slow")).toBe(
      true,
    );
    await expect(client.call("agents.list", { projectId })).rejects.toMatchObject({ code: -32603, message: TIMEOUT_ERROR });
    await expect(client.call("browser.removeProject", { projectId })).resolves.toEqual({ ok: true });
    await expect(client.call("connection.projectInfo", { projectId })).rejects.toMatchObject({ code: 100 });
  });
});

describe("browser rpc connection close frame", () => {
  let app: BrowserRpcApp;
  let client: RpcClient;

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

  it("stops a connection after a close frame while other connections keep receiving events", async () => {
    const { projectId } = await client.call<{ projectId: string }>("browser.createProject", { name: "closing" });
    const [agent] = await client.call<Array<{ id: string }>>("agents.list", { projectId });
    const scope = busScope(projectId, "session");
    const createSession = (title: string) => client.call("sessions.create", { projectId, agentId: agent.id, title });
    const provider = app.registry.get(projectId)!.rpc.channels.get("session")!;
    const attach = provider.attach.bind(provider);
    const detaches: Array<ReturnType<typeof vi.fn>> = [];
    vi.spyOn(provider, "attach").mockImplementation((emit) => {
      const detach = vi.fn(attach(emit));
      detaches.push(detach);
      return detach;
    });

    const channel = new MessageChannel();
    const frames: RpcServerFrame[] = [];
    channel.port2.onmessage = (ev: MessageEvent) => {
      if (typeof ev.data === "string") frames.push(JSON.parse(ev.data) as RpcServerFrame);
    };
    app.attachPort(channel.port1);
    channel.port2.postMessage({ type: "sub", id: 1, scope });
    const kept: RpcEventFrame[] = [];
    client.onEvent(scope, (event) => kept.push(event));
    await client.subscribe(scope);
    await vi.waitFor(() => expect(frames.map((frame) => frame.type)).toContain("snapshot"));

    await createSession("before the close");
    await vi.waitFor(() => {
      expect(frames.filter((frame) => frame.type === "event")).toHaveLength(1);
      expect(kept).toHaveLength(1);
    });

    channel.port2.postMessage({ type: "close" });
    await vi.waitFor(() => expect(detaches.map((detach) => detach.mock.calls.length)).toEqual([1, 0]));

    await createSession("after the close");
    await vi.waitFor(() => expect(kept).toHaveLength(2));
    channel.port2.postMessage({ type: "ping" });
    await sleep(150);
    expect(frames.filter((frame) => frame.type === "event")).toHaveLength(1);
    expect(frames.map((frame) => frame.type)).not.toContain("pong");
  });
});

describe("browser rpc session ownership", () => {
  let app: BrowserRpcApp;
  let client: RpcClient;

  beforeAll(async () => {
    await wipeOpfs();
    app = await BrowserRpcApp.create({ appVersion: "test" });
    client = await connect(app);
  });

  afterAll(async () => {
    client.dispose();
    await app.registry.removeAll();
    await wipeOpfs();
  });

  it("sessions.delete refuses another agent's session with 100 and keeps it active", async () => {
    const { projectId } = await client.call<{ projectId: string }>("browser.createProject", { name: "owners" });
    const [owner] = await client.call<Array<{ id: string }>>("agents.list", { projectId });
    const other = await client.call<{ id: string }>("agents.create", {
      projectId,
      slugBase: "other-agent",
      content: AGENT_PROFILE,
    });
    const { sessionId } = await client.call<{ sessionId: string }>("sessions.create", {
      projectId,
      agentId: owner.id,
      title: "owned",
    });

    await expect(client.call("sessions.delete", { projectId, agentId: other.id, sessionId })).rejects.toMatchObject({
      code: 100,
      message: `Session "${sessionId}" is not available`,
    });

    await expect(client.call("sessions.get", { projectId, agentId: owner.id, sessionId })).resolves.toMatchObject({
      status: "active",
    });
    await expect(client.call("sessions.listByAgent", { projectId, agentId: other.id })).resolves.toEqual([]);
    await expect(client.call("sessions.delete", { projectId, agentId: owner.id, sessionId })).resolves.toEqual({ ok: true });
  });
});

describe("browser lazy stores after a failed open", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keep answering with the reason the session database could not be opened", async () => {
    vi.spyOn(IdbSessionStore, "open").mockRejectedValue(new Error('IndexedDB open of "sessions" is blocked'));
    const store = new LazySessionStore(`lazy-stores/blocked-${crypto.randomUUID()}`, "agent-1");

    await expect(store.ready).rejects.toThrow("is blocked");

    expect(() => store.listSessions()).toThrow("is blocked");
    expect(() => store.createSession()).toThrow("is blocked");
    expect(() => store.readEvents("s1")).toThrow("is blocked");
  });

  it("keep answering with the reason the memory database could not be opened", async () => {
    vi.spyOn(IdbMemoryStore, "open").mockRejectedValue(new Error('IndexedDB open of "memory" is blocked'));
    const store = new LazyMemoryStore(`lazy-stores/blocked-${crypto.randomUUID()}`, {} as FsPort);

    await expect(store.ready).rejects.toThrow("is blocked");

    expect(() => store.list()).toThrow("is blocked");
    expect(() => store.save("late")).toThrow("is blocked");
    await expect(store.getCore()).rejects.toThrow("is blocked");
  });
});
