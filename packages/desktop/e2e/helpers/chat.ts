import { _electron as electron, type ElectronApplication, type Page, type WebSocketRoute } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { electronLaunchArgs } from "./electron";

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
    args: electronLaunchArgs(mainEntry, userDataDir),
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

export function turnStartEvent(seq: number): MockEvent {
  return {
    type: "session_event",
    event: { type: "turn/start", seq, time: seq, data: {} },
  };
}

export function turnEndEvent(
  seq: number,
  reason: "completed" | "aborted" | "error" = "completed",
): MockEvent {
  return {
    type: "session_event",
    event: { type: "turn/end", seq, time: seq, data: { reason } },
  };
}

export function userMessageEvent(
  seq: number,
  text: string,
  clientId?: string,
): MockEvent {
  return {
    type: "session_event",
    event: {
      type: "user/message",
      seq,
      time: seq,
      data: {
        message: { role: "user", content: [{ type: "text", text }], timestamp: seq },
      },
    },
    ...(clientId !== undefined ? { clientId } : {}),
  };
}

export function assistantMessageEvent(
  seq: number,
  content: unknown[],
  extra: Record<string, unknown> = {},
): MockEvent {
  return {
    type: "session_event",
    event: {
      type: "assistant/message",
      seq,
      time: seq,
      data: {
        message: { role: "assistant", content, timestamp: seq, ...extra },
      },
    },
  };
}

export function toolResultEvent(
  seq: number,
  toolCallId: string,
  toolName: string,
  contentText: string,
  options: { details?: unknown; isError?: boolean } = {},
): MockEvent {
  return {
    type: "session_event",
    event: {
      type: "tool/result",
      seq,
      time: seq,
      data: {
        message: {
          role: "toolResult",
          toolCallId,
          toolName,
          content: [{ type: "text", text: contentText }],
          isError: options.isError ?? false,
          ...(options.details !== undefined ? { details: options.details } : {}),
          timestamp: seq,
        },
      },
    },
  };
}

export function isTurnEndEvent(event: MockEvent): boolean {
  if (event.type !== "session_event") return false;
  const inner = event.event;
  return (
    typeof inner === "object" &&
    inner !== null &&
    (inner as { type?: unknown }).type === "turn/end"
  );
}

function nextSeqOf(events: MockEvent[]): number {
  let maxSeq = -1;
  for (const event of events) {
    if (event.type !== "session_event") continue;
    const inner = event.event;
    if (typeof inner === "object" && inner !== null) {
      const seq = (inner as { seq?: unknown }).seq;
      if (typeof seq === "number" && seq > maxSeq) maxSeq = seq;
    }
  }
  return maxSeq + 1;
}

export function assistantTextMessage(
  text: string,
  options: { userText?: string; clientId?: string; baseSeq?: number } = {},
): MockEvent[] {
  const base = options.baseSeq ?? 0;
  return [
    turnStartEvent(base),
    userMessageEvent(base + 1, options.userText ?? "test message", options.clientId),
    { type: "assistant_stream", streamId: "s1", text },
    assistantMessageEvent(base + 2, [{ type: "text", text }]),
    turnEndEvent(base + 3, "completed"),
  ];
}

export function assistantFailedMessage(
  errorMessage: string,
  options: { userText?: string; clientId?: string; baseSeq?: number } = {},
): MockEvent[] {
  const base = options.baseSeq ?? 0;
  return [
    turnStartEvent(base),
    userMessageEvent(base + 1, options.userText ?? "test message", options.clientId),
    { type: "assistant_stream", streamId: "s1", text: "" },
    assistantMessageEvent(base + 2, [], { stopReason: "error", errorMessage }),
    turnEndEvent(base + 3, "error"),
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
    channel.send({ type: "session_ready", lastSeq: -1, replay: true, running: false });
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
  const abortSeq = nextSeqOf(events);
  await mockRpcChat(page, port, (connection) => {
    connection.onMessage((message) => {
      if (message.type === "message") {
        for (const event of events) connection.send(event);
      } else if (message.type === "abort") {
        connection.send(turnEndEvent(abortSeq, "aborted"));
      }
    });
  });
}

export async function mockStreamingWithoutEnd(page: Page, port: number, eventsBeforeEnd: MockEvent[]): Promise<{ complete: () => void }> {
  const pending: MockRpcChatConnection[] = [];
  const endSeq = nextSeqOf(eventsBeforeEnd);

  await mockRpcChat(page, port, (connection) => {
    connection.onMessage((message) => {
      if (message.type === "message") {
        for (const event of eventsBeforeEnd) connection.send(event);
        pending.push(connection);
      } else if (message.type === "abort") {
        connection.send(turnEndEvent(endSeq, "aborted"));
      }
    });
  });

  return {
    complete: () => {
      for (const connection of pending) connection.send(turnEndEvent(endSeq, "completed"));
      pending.length = 0;
    },
  };
}

export function createStreamingSequence(): MockEvent[] {
  return [
    turnStartEvent(0),
    userMessageEvent(1, "test message"),
    { type: "assistant_stream", streamId: "s1", text: "" },
    { type: "assistant_stream", streamId: "s1", text: "Hello" },
    assistantMessageEvent(2, [
      { type: "text", text: "Hello world" },
      { type: "toolCall", id: "tc1", name: "read_file", arguments: { path: "a.md" } },
    ]),
    { type: "tool_start", toolCallId: "tc1", toolName: "read_file", args: { path: "a.md" } },
    { type: "tool_update", toolCallId: "tc1", toolName: "read_file", args: { path: "a.md" }, partialResult: "content" },
    toolResultEvent(3, "tc1", "read_file", "content"),
    { type: "assistant_stream", streamId: "s2", text: "" },
    { type: "assistant_stream", streamId: "s2", text: "Based on" },
    assistantMessageEvent(4, [{ type: "text", text: "Based on the file content." }]),
    turnEndEvent(5, "completed"),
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
  const sockets: MockRpcChatConnection[] = [];
  const sinceValues: number[] = [];
  let receivedMessages = 0;
  let lastSeq = -1;
  let streamCounter = 0;
  let currentStreamId: string | undefined;
  let inFlightAssistant: MockEvent | undefined;
  let running = false;

  const broadcast = (event: MockEvent): void => {
    for (const socket of sockets) socket.broadcast(event);
  };

  const persist = (event: MockEvent): MockEvent => {
    log.push(event);
    return event;
  };

  const persistTurnStart = (): MockEvent => {
    const seq = ++lastSeq;
    return persist({ type: "turn/start", seq, time: seq, data: {} });
  };

  const persistAssistant = (text: string): MockEvent => {
    const seq = ++lastSeq;
    return persist({
      type: "assistant/message",
      seq,
      time: seq,
      data: { message: { role: "assistant", content: [{ type: "text", text }], timestamp: seq } },
    });
  };

  const persistTurnEnd = (): MockEvent => {
    const seq = ++lastSeq;
    return persist({ type: "turn/end", seq, time: seq, data: { reason: "completed" } });
  };

  await mockRpcChat(page, port, (socket) => {
    sockets.push(socket);

    socket.onChatSubscribe((channel) => {
      const since = channel.since;
      if (since !== undefined) sinceValues.push(since);
      channel.send({ type: "session_ready", lastSeq, replay: true, running });
      if (since !== undefined) {
        const replay = log.filter((event) => (event.seq as number) > since);
        if (replay.length > 0) channel.send({ type: "replay_events", events: replay });
        channel.send({ type: "replay_done" });
      }
      if (inFlightAssistant !== undefined) {
        channel.send(inFlightAssistant);
      }
    });

    socket.onMessage((message) => {
      if (message.type !== "message") return;
      receivedMessages += 1;
      streamCounter += 1;
      currentStreamId = `s${streamCounter}`;
      running = true;
      inFlightAssistant = undefined;
      const turnStart = persistTurnStart();
      const seq = ++lastSeq;
      const userMessage = { role: "user", content: message.content, timestamp: seq };
      const userEvent = persist({
        type: "user/message",
        seq,
        time: seq,
        data: { message: userMessage },
      });
      broadcast({ type: "session_event", event: turnStart });
      broadcast({
        type: "session_event",
        event: userEvent,
        ...(message.clientId ? { clientId: message.clientId } : {}),
      });
    });
  });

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
      const streamId = currentStreamId;
      if (streamId === undefined) return;
      const frame: MockEvent = { type: "assistant_stream", streamId, text };
      inFlightAssistant = frame;
      broadcast(frame);
    },

    finishAssistant(text: string) {
      const assistantEvent = persistAssistant(text);
      const turnEnd = persistTurnEnd();
      running = false;
      currentStreamId = undefined;
      inFlightAssistant = undefined;
      broadcast({ type: "session_event", event: assistantEvent });
      broadcast({ type: "session_event", event: turnEnd });
    },

    completeMessageWhileDisconnected(text: string) {
      if (currentStreamId === undefined) return;
      persistAssistant(text);
      streamCounter += 1;
      currentStreamId = `s${streamCounter}`;
      inFlightAssistant = { type: "assistant_stream", streamId: currentStreamId, text: "" };
    },

    completeWhileDisconnected(text: string) {
      persistAssistant(text);
      persistTurnEnd();
      running = false;
      currentStreamId = undefined;
      inFlightAssistant = undefined;
    },
  };
}
