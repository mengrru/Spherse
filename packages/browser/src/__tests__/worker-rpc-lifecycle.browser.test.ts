import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "../worker/polyfills.js";
import { busScope, type RpcClientFrame, type RpcEventFrame, type RpcServerFrame } from "@spherse/contracts";
import { RpcClient, type RpcTransport } from "@spherse/rpc";
import type { RpcLogger } from "@spherse/rpc/host";
import { BrowserRpcApp } from "../worker/rpc-app.js";

const AGENT_PROFILE = `---
name: Late Agent
tools:
  - read_file
---

Agent created by the browser rpc tests.`;

const STILL_LOADING = "project stores are still loading, opening the project anyway";
const TIMEOUT_ERROR = "project stores are still loading after 200ms";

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
  vi.spyOn(IDBFactory.prototype, "open").mockImplementation((name) => {
    if (!String(name).startsWith("spherse-sessions:")) return realOpen.call(indexedDB, name);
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

  it("answers -32603 for the stuck project's calls while other projects and host-level calls keep working", async () => {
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
    await expect(client.call("agents.list", { projectId: healthy })).resolves.toEqual([
      expect.objectContaining({ id: expect.any(String) }),
    ]);
    await expect(client.call("connection.info")).resolves.toBeInstanceOf(Object);
  });

  it("still registers a project whose stores do not finish loading, and says so", async () => {
    hangSessionDatabaseOpens();

    const { projectId } = await client.call<{ projectId: string }>("browser.createProject", { name: "slow" });

    await expect(client.call("connection.projects")).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: projectId, name: "slow" })]),
    );
    expect(
      logs.entries.some(
        ({ obj, msg }) => msg === STILL_LOADING && (obj as { dirName?: string }).dirName === "slow",
      ),
    ).toBe(true);
    await expect(client.call("agents.list", { projectId })).rejects.toMatchObject({ code: -32603, message: TIMEOUT_ERROR });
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
    channel.port2.postMessage({ type: "ping" });
    await vi.waitFor(() => expect(frames.map((frame) => frame.type)).toContain("pong"));

    await createSession("after the close");
    await vi.waitFor(() => expect(kept).toHaveLength(2));
    await sleep(150);
    expect(frames.filter((frame) => frame.type === "event")).toHaveLength(1);
  });
});
