import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "../worker/polyfills.js";
import { busScope, chatScope, type RpcClientFrame, type RpcEventFrame, type RpcServerFrame } from "@spherse/contracts";
import { RpcClient, type RpcTransport } from "@spherse/rpc";
import { BrowserRpcApp } from "../worker/rpc-app.js";

const AGENT_PROFILE = `---
name: Late Agent
tools:
  - read_file
---

Agent created by the browser rpc tests.`;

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

describe("browser rpc app dispose", () => {
  afterAll(async () => {
    await wipeOpfs();
  });

  it("dispose() is idempotent, closes projects cleanly, and preserves persisted projects for the next worker", async () => {
    await wipeOpfs();
    const app1 = await BrowserRpcApp.create({ appVersion: "test" });
    const client1 = await connect(app1);
    const { projectId } = await client1.call<{ projectId: string }>("browser.createProject", { name: "persist-me" });
    expect(app1.registry.list()).toEqual([projectId]);

    await Promise.all([app1.dispose(), app1.dispose()]);
    client1.dispose();
    expect(app1.registry.list()).toEqual([]);

    const app2 = await BrowserRpcApp.create({ appVersion: "test" });
    const client2 = await connect(app2);
    try {
      const projects = await client2.call<Array<{ id: string; name: string }>>("connection.projects");
      expect(projects).toEqual([expect.objectContaining({ id: projectId, name: "persist-me" })]);
    } finally {
      client2.dispose();
      await app2.dispose();
    }
  });

  it("ignores worker-level ping control messages on attached ports without disrupting RPC calls", async () => {
    await wipeOpfs();
    const app = await BrowserRpcApp.create({ appVersion: "test" });
    const channel = new MessageChannel();
    app.attachPort(channel.port1);
    const client = new RpcClient(new MessagePortTransport(channel.port2));
    try {
      await client.connect();
      channel.port2.postMessage({ type: "spherse-worker-ping", id: 1 });
      const info = await client.call<{ appVersion: string | null }>("connection.info");
      expect(info.appVersion).toBe("test");
    } finally {
      client.dispose();
      await app.dispose();
    }
  });

  it("binds port.onmessage and port.onmessageerror before emitting spherse-worker-ready", async () => {
    await wipeOpfs();
    const app = await BrowserRpcApp.create({ appVersion: "test" });
    try {
      const received: unknown[] = [];
      let sawHandlersAtReady = false;
      const port = {
        onmessage: null as ((ev: MessageEvent) => unknown) | null,
        onmessageerror: null as ((ev: MessageEvent) => unknown) | null,
        postMessage(data: unknown) {
          received.push(data);
          if (
            typeof data === "object" &&
            data !== null &&
            (data as { type?: unknown }).type === "spherse-worker-ready"
          ) {
            sawHandlersAtReady = this.onmessage !== null && this.onmessageerror !== null;
            this.onmessage?.({ data: { type: "ping" } } as MessageEvent);
          }
        },
      };

      app.attachPort(port);

      expect(sawHandlersAtReady).toBe(true);
      expect(received).toContainEqual({ type: "spherse-worker-ready" });
      expect(received.some((item) => typeof item === "string" && JSON.parse(item).type === "pong")).toBe(true);
    } finally {
      await app.dispose();
    }
  });

  it("supports multi-turn chat.send across BrowserRpcApp rebuild once resubscribed, and returns structured not_subscribed before resubscribe", async () => {
    await wipeOpfs();
    const app1 = await BrowserRpcApp.create({ appVersion: "test" });
    const client1 = await connect(app1);
    let projectId = "";
    let agentId = "";
    let sessionId = "";
    try {
      const created = await client1.call<{ projectId: string }>("browser.createProject", { name: "chat-rebuild" });
      projectId = created.projectId;
      const [agent] = await client1.call<Array<{ id: string }>>("agents.list", { projectId });
      agentId = agent.id;
      const session = await client1.call<{ sessionId: string }>("sessions.create", {
        projectId,
        agentId,
        title: "multi-turn",
      });
      sessionId = session.sessionId;
      const sendSpy1 = vi
        .spyOn(app1.registry.get(projectId)!.handle.sessions, "sendMessage")
        .mockResolvedValue(undefined);

      const scope = chatScope(projectId, agentId, sessionId);
      await client1.subscribe(scope);
      await expect(
        client1.call("chat.send", { projectId, agentId, sessionId, content: "turn-1", clientId: "c1" }),
      ).resolves.toEqual({ ok: true });
      expect(sendSpy1).toHaveBeenCalledTimes(1);
    } finally {
      client1.dispose();
      await app1.dispose();
    }

    const app2 = await BrowserRpcApp.create({ appVersion: "test" });
    const client2 = await connect(app2);
    try {
      const sendSpy2 = vi
        .spyOn(app2.registry.get(projectId)!.handle.sessions, "sendMessage")
        .mockResolvedValue(undefined);

      await expect(
        client2.call("chat.send", { projectId, agentId, sessionId, content: "turn-2-unsubscribed", clientId: "c2" }),
      ).rejects.toMatchObject({
        code: 102,
        message: "Not subscribed to session",
        data: { code: "not_subscribed" },
      });
      expect(sendSpy2).not.toHaveBeenCalled();

      await client2.subscribe(chatScope(projectId, agentId, sessionId));
      await expect(
        client2.call("chat.send", { projectId, agentId, sessionId, content: "turn-2", clientId: "c2" }),
      ).resolves.toEqual({ ok: true });
      await expect(
        client2.call("chat.send", { projectId, agentId, sessionId, content: "turn-3", clientId: "c3" }),
      ).resolves.toEqual({ ok: true });
      expect(sendSpy2).toHaveBeenCalledTimes(2);
    } finally {
      client2.dispose();
      await app2.dispose();
    }
  });

  it("self-heals a corrupt OPFS session event log with duplicate seq 7 on history load and session restore", async () => {
    await wipeOpfs();
    const app1 = await BrowserRpcApp.create({ appVersion: "test" });
    const client1 = await connect(app1);
    let projectId = "";
    let agentId = "";
    let sessionId = "";
    let relAgentDir = "";
    let projectDirName = "";
    try {
      const created = await client1.call<{ projectId: string }>("browser.createProject", { name: "heal-corrupt" });
      projectId = created.projectId;
      const [agent] = await client1.call<Array<{ id: string }>>("agents.list", { projectId });
      agentId = agent.id;
      const session = await client1.call<{ sessionId: string }>("sessions.create", {
        projectId,
        agentId,
        title: "corrupt-history",
      });
      sessionId = session.sessionId;
      const record = app1.registry.get(projectId)!;
      projectDirName = record.entry.dirName;
      const agentStore = record.handle.agents.get(agentId)!;
      relAgentDir = agentStore.getRelAgentDir();
      await agentStore.sessions.appendEvents(
        sessionId,
        [
          { seq: 0, type: "user/message", time: 1, data: { message: { role: "user", content: "q0", timestamp: 1 } } },
          { seq: 1, type: "turn/start", time: 2, data: {} },
          { seq: 2, type: "turn/end", time: 3, data: { reason: "completed" } },
          { seq: 3, type: "user/message", time: 4, data: { message: { role: "user", content: "q1", timestamp: 4 } } },
          { seq: 4, type: "turn/start", time: 5, data: {} },
          { seq: 5, type: "turn/end", time: 6, data: { reason: "completed" } },
          { seq: 6, type: "turn/start", time: 7, data: {} },
          { seq: 7, type: "turn/end", time: 8, data: { reason: "aborted" } },
        ],
        1,
      );
    } finally {
      client1.dispose();
      await app1.dispose();
    }

    const opfsRoot = await navigator.storage.getDirectory();
    let dir: FileSystemDirectoryHandle = opfsRoot;
    for (const part of ["projects", projectDirName, ...relAgentDir.split("/"), "sessions", sessionId]) {
      if (!part) continue;
      dir = await dir.getDirectoryHandle(part, { create: false });
    }
    const chunkHandle = await dir.getFileHandle("00000000.jsonl", { create: false });
    const existingText = await (await chunkHandle.getFile()).text();
    const duplicateSeq7 = JSON.stringify({
      schemaVersion: 1,
      seq: 7,
      type: "assistant/message",
      time: 9,
      data: {
        message: {
          role: "assistant",
          content: [{ type: "text", text: "salvaged answer" }],
          api: "openai-responses",
          provider: "openai",
          model: "gpt-4o",
          usage: {
            input: 1,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: 9,
        },
      },
    });
    const writable = await chunkHandle.createWritable();
    await writable.write(`${existingText}${duplicateSeq7}\n`);
    await writable.close();

    const app2 = await BrowserRpcApp.create({ appVersion: "test" });
    const client2 = await connect(app2);
    try {
      const page = await client2.call<{ entries: Array<{ id: number; message: { role: string } }> }>(
        "sessions.messagesPage",
        { projectId, agentId, sessionId, limit: 20 },
      );
      expect(page.entries.map((entry) => [entry.id, entry.message.role])).toEqual([
        [0, "user"],
        [3, "user"],
        [7, "assistant"],
      ]);

      await client2.subscribe(chatScope(projectId, agentId, sessionId));
      await vi.waitFor(async () => {
        const eventsAfterRestore = await app2.registry
          .get(projectId)!
          .handle.agents.get(agentId)!
          .sessions.readEvents(sessionId);
        expect(eventsAfterRestore.map((e) => [e.seq, e.type])).toEqual([
          [0, "user/message"],
          [1, "turn/start"],
          [2, "turn/end"],
          [3, "user/message"],
          [4, "turn/start"],
          [5, "turn/end"],
          [6, "turn/start"],
          [7, "assistant/message"],
          [8, "turn/end"],
        ]);
      });
    } finally {
      client2.dispose();
      await app2.dispose();
    }
  });
});
