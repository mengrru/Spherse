import { _electron as electron, type ElectronApplication, type Page, type WebSocketRoute } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, "../..");
const mainEntry = path.join(appRoot, "dist", "main", "index.js");
const rendererEntry = path.join(appRoot, "dist", "renderer", "index.html");
const navToken = Date.now();

export interface ChatProject {
  root: string;
  projectId: string;
}

export interface MockEvent {
  type: string;
  [key: string]: unknown;
}

export async function createChatProject(): Promise<ChatProject> {
  const root = await mkdtemp(path.join(tmpdir(), "spherse-e2e-chat-"));
  await mkdir(path.join(root, ".spherse", "agents"), { recursive: true });
  const projectId = Math.random().toString(36).slice(2, 10);
  await writeFile(
    path.join(root, ".spherse", "project.yaml"),
    `id: ${projectId}\nname: Test\ncreated: ${Date.now()}\ndefaultModel: gemini-2.5-pro\n`,
  );
  await writeFile(path.join(root, "AGENTS.md"), "# Test\n");
  await mkdir(path.join(root, ".spherse", "agents", "assistant"), { recursive: true });
  await writeFile(
    path.join(root, ".spherse", "agents", "assistant", "profile.md"),
    [
      "---",
      "id: assistant-1",
      "name: Assistant",
      "type: assistant",
      "model: deepseek-v4-flash",
      "tools: []",
      "---",
      "You help with everything.",
      "",
    ].join("\n"),
  );
  return { root, projectId };
}

export async function launchChatApp(project: ChatProject): Promise<{ app: ElectronApplication; page: Page }> {
  const userDataDir = await mkdtemp(path.join(tmpdir(), "spherse-e2e-chat-user-"));
  const app = await electron.launch({
    args: [mainEntry, `--user-data-dir=${userDataDir}`],
    cwd: appRoot,
    env: {
      ...process.env,
      NODE_ENV: "test",
      ELECTRON_ENABLE_LOGGING: "1",
      XDG_CONFIG_HOME: userDataDir,
    },
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.waitForLoadState("domcontentloaded");
  await openProjectInApp(page, project);
  return { app, page };
}

export async function getServerPort(page: Page): Promise<number> {
  return page.evaluate(() => window.electronAPI.getServerPort());
}

export async function navigateToSession(page: Page, projectId: string, sessionId: string): Promise<void> {
  const projectUrl = `/project/${projectId}/chat/${sessionId}`;
  await page.goto(`file://${rendererEntry}?e2e=${navToken}#${projectUrl}`);
}

export async function navigateToProjectRoot(page: Page, projectId: string): Promise<void> {
  await page.goto(`file://${rendererEntry}?e2e=${Date.now()}#/project/${projectId}`);
}

export async function openProjectInApp(page: Page, project: ChatProject): Promise<void> {
  await page.evaluate(async ({ id, projectRoot }) => {
    await window.electronAPI.openProject(projectRoot);
    await window.electronAPI.addOpenProject(id, projectRoot);
    await window.electronAPI.setLastActiveProject(id);
  }, { id: project.projectId, projectRoot: project.root });
}

export function assistantTextMessage(text: string): MockEvent[] {
  return [
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "message_start", message: { role: "user", content: [{ type: "text", text: "test message" }] } },
    { type: "message_end", message: { role: "user", content: [{ type: "text", text: "test message" }] } },
    { type: "message_start", message: { role: "assistant", content: [] } },
    { type: "message_update", message: { role: "assistant", content: [{ type: "text", text }] } },
    { type: "message_end", message: { role: "assistant", content: [{ type: "text", text }] } },
    { type: "turn_end", message: { role: "assistant", content: [{ type: "text", text }] }, toolResults: [] },
    { type: "agent_end", messages: [] },
  ];
}

export function assistantFailedMessage(errorMessage: string): MockEvent[] {
  return [
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "message_start", message: { role: "user", content: [{ type: "text", text: "test message" }] } },
    { type: "message_end", message: { role: "user", content: [{ type: "text", text: "test message" }] } },
    { type: "message_start", message: { role: "assistant", content: [] } },
    { type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage } },
    { type: "turn_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage }, toolResults: [] },
    { type: "agent_end", messages: [] },
  ];
}

export type MockChatClientMessage =
  | { type: "message"; content: string; clientId?: string }
  | { type: "retry" }
  | { type: "withdraw" }
  | { type: "abort" }
  | { type: "resolve_control_request"; requestId: string };

export interface MockChatChannel {
  readonly projectId: string;
  readonly agentId: string;
  readonly sessionId: string;
  readonly since: number | undefined;
  send(event: MockEvent): void;
}

export interface MockRpcChatConnection {
  onMessage(handler: (message: MockChatClientMessage) => void): void;
  onChatSubscribe(handler: (channel: MockChatChannel) => void): void;
  onChatUnsubscribe(handler: (channel: MockChatChannel) => void): void;
  send(event: MockEvent): void;
  broadcast(event: MockEvent): void;
  close(): Promise<void>;
}

interface RpcClientFrame {
  type: string;
  id?: number;
  scope?: string;
  since?: number;
  method?: string;
  params?: Record<string, unknown>;
}

const CHAT_METHOD_MESSAGE_TYPES: Record<string, MockChatClientMessage["type"]> = {
  "chat.send": "message",
  "chat.retry": "retry",
  "chat.withdraw": "withdraw",
  "chat.abort": "abort",
  "chat.resolveControlRequest": "resolve_control_request",
};

function chatScopeOf(projectId: unknown, agentId: unknown, sessionId: unknown): string | undefined {
  if (typeof projectId !== "string" || typeof agentId !== "string" || typeof sessionId !== "string") return undefined;
  return `chat:${projectId}:${agentId}:${sessionId}`;
}

class RpcChatConnection implements MockRpcChatConnection {
  private readonly channels = new Map<string, MockChatChannel>();
  private messageHandler: ((message: MockChatClientMessage) => void) | undefined;
  private subscribeHandler: ((channel: MockChatChannel) => void) | undefined;
  private unsubscribeHandler: ((channel: MockChatChannel) => void) | undefined;
  private lastChannel: MockChatChannel | undefined;

  constructor(private readonly ws: WebSocketRoute) {}

  handleClientFrame(raw: string | Buffer, forward: (frame: string | Buffer) => void): void {
    let frame: RpcClientFrame;
    try {
      frame = JSON.parse(String(raw)) as RpcClientFrame;
    } catch {
      forward(raw);
      return;
    }
    if (frame.type === "sub" && frame.scope?.startsWith("chat:")) {
      this.subscribe(frame);
      return;
    }
    if (frame.type === "unsub" && frame.scope?.startsWith("chat:")) {
      this.unsubscribe(frame);
      return;
    }
    const messageType = frame.type === "call" ? CHAT_METHOD_MESSAGE_TYPES[frame.method ?? ""] : undefined;
    if (frame.type === "call" && messageType) {
      this.ws.send(JSON.stringify({ type: "result", id: frame.id, ok: true, data: { ok: true } }));
      this.dispatch(messageType, frame.params ?? {});
      return;
    }
    forward(raw);
  }

  onMessage(handler: (message: MockChatClientMessage) => void): void {
    this.messageHandler = handler;
  }

  onChatSubscribe(handler: (channel: MockChatChannel) => void): void {
    this.subscribeHandler = handler;
  }

  onChatUnsubscribe(handler: (channel: MockChatChannel) => void): void {
    this.unsubscribeHandler = handler;
  }

  send(event: MockEvent): void {
    if (this.lastChannel) {
      this.lastChannel.send(event);
      return;
    }
    this.broadcast(event);
  }

  broadcast(event: MockEvent): void {
    for (const channel of this.channels.values()) channel.send(event);
  }

  close(): Promise<void> {
    return this.ws.close();
  }

  private subscribe(frame: RpcClientFrame): void {
    const scope = frame.scope ?? "";
    const [, projectId, agentId, sessionId] = scope.split(":");
    const channel: MockChatChannel = {
      projectId,
      agentId,
      sessionId,
      since: frame.since,
      send: (event) => this.sendEvent(scope, event),
    };
    this.channels.set(scope, channel);
    this.ws.send(JSON.stringify({ type: "snapshot", id: frame.id, events: [] }));
    if (this.subscribeHandler) {
      this.subscribeHandler(channel);
      return;
    }
    channel.send({ type: "session_ready", lastSeq: -1, replay: true });
    if (channel.since !== undefined) channel.send({ type: "replay_done" });
  }

  private unsubscribe(frame: RpcClientFrame): void {
    const scope = frame.scope ?? "";
    const channel = this.channels.get(scope);
    this.channels.delete(scope);
    if (this.lastChannel === channel) this.lastChannel = undefined;
    this.ws.send(JSON.stringify({ type: "result", id: frame.id, ok: true, data: { ok: true } }));
    if (channel) this.unsubscribeHandler?.(channel);
  }

  private dispatch(type: MockChatClientMessage["type"], params: Record<string, unknown>): void {
    const scope = chatScopeOf(params.projectId, params.agentId, params.sessionId);
    const channel = (scope ? this.channels.get(scope) : undefined) ?? this.lastChannel;
    if (channel) this.lastChannel = channel;
    const message: MockChatClientMessage = type === "message"
      ? { type, content: String(params.content ?? ""), ...(params.clientId ? { clientId: String(params.clientId) } : {}) }
      : type === "resolve_control_request"
        ? { type, requestId: String(params.requestId ?? "") }
        : { type };
    this.messageHandler?.(message);
  }

  private sendEvent(scope: string, event: MockEvent): void {
    this.ws.send(JSON.stringify({
      type: "event",
      scope,
      event: event.type,
      payload: event,
      ts: typeof event.time === "number" ? event.time : Date.now(),
    }));
  }
}

export async function mockRpcChat(
  page: Page,
  port: number,
  onConnection: (connection: MockRpcChatConnection) => void,
): Promise<void> {
  await page.routeWebSocket(`ws://localhost:${port}/ws/rpc**`, (ws) => {
    const server = ws.connectToServer();
    const connection = new RpcChatConnection(ws);
    onConnection(connection);
    ws.onMessage((raw) => connection.handleClientFrame(raw, (frame) => server.send(frame)));
  });
}

export async function mockChatWebSocket(page: Page, port: number, events: MockEvent[]): Promise<void> {
  await mockRpcChat(page, port, (connection) => {
    connection.onMessage((message) => {
      if (message.type === "message") {
        for (const event of events) connection.send(event);
      } else if (message.type === "abort") {
        connection.send({ type: "agent_end", messages: [] });
      }
    });
  });
}

export async function mockStreamingWithoutEnd(page: Page, port: number, eventsBeforeEnd: MockEvent[]): Promise<{ complete: () => void }> {
  const pending: MockRpcChatConnection[] = [];

  await mockRpcChat(page, port, (connection) => {
    connection.onMessage((message) => {
      if (message.type === "message") {
        for (const event of eventsBeforeEnd) connection.send(event);
        pending.push(connection);
      } else if (message.type === "abort") {
        connection.send({ type: "agent_end", messages: [] });
      }
    });
  });

  return {
    complete: () => {
      for (const connection of pending) connection.send({ type: "agent_end", messages: [] });
      pending.length = 0;
    },
  };
}

export function createStreamingSequence(): MockEvent[] {
  return [
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "message_start", message: { role: "user", content: [{ type: "text", text: "test message" }] } },
    { type: "message_end", message: { role: "user", content: [{ type: "text", text: "test message" }] } },
    { type: "message_start", message: { role: "assistant", content: [] } },
    { type: "message_update", message: { role: "assistant", content: [{ type: "text", text: "Hello" }] } },
    { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Hello world" }] } },
    { type: "tool_execution_start", toolCallId: "tc1", toolName: "read_file", args: { path: "a.md" } },
    { type: "tool_execution_update", toolCallId: "tc1", toolName: "read_file", args: { path: "a.md" }, partialResult: "content" },
    { type: "tool_execution_end", toolCallId: "tc1", toolName: "read_file", result: "content", isError: false },
    { type: "message_start", message: { role: "assistant", content: [] } },
    { type: "message_update", message: { role: "assistant", content: [{ type: "text", text: "Based on" }] } },
    { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Based on the file content." }] } },
    { type: "turn_end", message: { role: "assistant", content: [{ type: "text", text: "Based on the file content." }] }, toolResults: [] },
    { type: "agent_end", messages: [] },
  ];
}

export interface V2ChatServer {
  readonly receivedMessages: number;
  sinceValues: number[];
  closeActiveSocket(): void;
  streamAssistant(text: string): void;
  finishAssistant(text: string): void;
  completeMessageWhileDisconnected(text: string): void;
  completeWhileDisconnected(text: string): void;
}

export async function mockV2ChatServer(page: Page, port: number): Promise<V2ChatServer> {
  const log: MockEvent[] = [];
  const runEvents: MockEvent[] = [];
  const sockets: MockRpcChatConnection[] = [];
  const sinceValues: number[] = [];
  let receivedMessages = 0;
  let lastSeq = -1;
  let messageCounter = 0;
  let currentMessageId: string | undefined;
  let running = false;

  const broadcast = (event: MockEvent): void => {
    for (const socket of sockets) socket.broadcast(event);
  };

  const persist = (event: MockEvent): MockEvent => {
    log.push(event);
    return event;
  };

  const persistAssistant = (text: string): number => {
    const seq = ++lastSeq;
    persist({
      type: "assistant/message",
      seq,
      time: seq,
      data: { message: { role: "assistant", content: [{ type: "text", text }], timestamp: seq } },
    });
    return seq;
  };

  const persistTurnEnd = (): void => {
    const seq = ++lastSeq;
    persist({ type: "turn/end", seq, time: seq, data: { reason: "completed" } });
  };

  await mockRpcChat(page, port, (socket) => {
    sockets.push(socket);

    socket.onChatSubscribe((channel) => {
      const since = channel.since;
      if (since !== undefined) sinceValues.push(since);
      channel.send({ type: "session_ready", lastSeq, replay: true });
      if (since !== undefined) {
        const replay = log.filter((event) => (event.seq as number) > since);
        if (replay.length > 0) channel.send({ type: "replay_events", events: replay });
        channel.send({ type: "replay_done" });
      }
      for (const event of runEvents) channel.send(event);
      channel.send({ type: "run_status", active: running });
    });

    socket.onMessage((message) => {
      if (message.type !== "message") return;
      receivedMessages += 1;
      messageCounter += 1;
      currentMessageId = `m${messageCounter}`;
      running = true;
      runEvents.length = 0;
      const seq = ++lastSeq;
      const userMessage = { role: "user", content: message.content, timestamp: seq };
      persist({
        type: "user/message",
        seq,
        time: seq,
        data: { message: userMessage },
      });
      broadcast({ type: "run_status", active: true });
      broadcast({
        type: "user_message",
        seq,
        message: userMessage,
        ...(message.clientId ? { clientId: message.clientId } : {}),
      });
    });
  });

  const recordRunEvent = (event: MockEvent): void => {
    if (event.type === "message_update") {
      for (let index = runEvents.length - 1; index >= 0; index -= 1) {
        if (runEvents[index].type === "message_update") {
          runEvents[index] = event;
          return;
        }
        if (runEvents[index].type === "message_start") break;
      }
    }
    runEvents.push(event);
  };

  return {
    sinceValues,

    get receivedMessages() {
      return receivedMessages;
    },

    closeActiveSocket() {
      const socket = sockets.pop();
      void socket?.close();
    },

    streamAssistant(text: string) {
      const messageId = currentMessageId;
      if (messageId === undefined) return;
      const start: MockEvent = { type: "message_start", message: { role: "assistant", content: [] }, messageId };
      const update: MockEvent = {
        type: "message_update",
        message: { role: "assistant", content: [{ type: "text", text }] },
        messageId,
      };
      if (!runEvents.some((event) => event.type === "message_start")) {
        runEvents.push(start);
        broadcast(start);
      }
      recordRunEvent(update);
      broadcast(update);
    },

    finishAssistant(text: string) {
      const messageId = currentMessageId;
      const seq = persistAssistant(text);
      persistTurnEnd();
      if (messageId !== undefined) {
        broadcast({
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text }], timestamp: lastSeq },
          messageId,
          seq,
        });
      }
      broadcast({ type: "agent_end", messages: [], seq: lastSeq });
      broadcast({ type: "run_status", active: false });
      running = false;
      currentMessageId = undefined;
      runEvents.length = 0;
    },

    completeMessageWhileDisconnected(text: string) {
      const messageId = currentMessageId;
      if (messageId === undefined) return;
      const seq = persistAssistant(text);
      runEvents.push({
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text }], timestamp: seq },
        messageId,
        seq,
      });
      messageCounter += 1;
      currentMessageId = `m${messageCounter}`;
      runEvents.push({
        type: "message_start",
        message: { role: "assistant", content: [], timestamp: lastSeq },
        messageId: currentMessageId,
      });
    },

    completeWhileDisconnected(text: string) {
      persistAssistant(text);
      persistTurnEnd();
      running = false;
      currentMessageId = undefined;
      runEvents.length = 0;
    },
  };
}
