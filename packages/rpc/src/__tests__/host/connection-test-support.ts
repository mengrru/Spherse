import { vi } from "vitest";
import { Type } from "@sinclair/typebox";
import type { SessionsService } from "@spherse/core";
import {
  RpcAppError,
  RpcConnectionHandler,
  RpcDispatcher,
  type RpcHandlerEntry,
  type RpcLogger,
} from "../../host/index.js";
import type { RpcConnectionHandlerOptions } from "../../host/connection.js";
import type { ChatAttachment, RpcChatHub } from "../../host/ports.js";
import { createRpcBusSource } from "../../registry/index.js";
import type { BusEmit, ChannelProvider } from "../../registry/registry.js";

export interface Frame {
  type: string;
  id?: number;
  ok?: boolean;
  data?: unknown;
  error?: { code: number; message: string; data?: unknown };
  scope?: string;
  event?: string;
  payload?: unknown;
  ts?: number;
  events?: unknown[];
}

export interface AttachmentMock {
  close: ReturnType<typeof vi.fn>;
  ready: Promise<void>;
  sendMessage: ReturnType<typeof vi.fn>;
  retryLastTurn: ReturnType<typeof vi.fn>;
  withdrawLastTurn: ReturnType<typeof vi.fn>;
  abort: ReturnType<typeof vi.fn>;
  resolveControlRequest: ReturnType<typeof vi.fn>;
}

export interface HubMock {
  hub: RpcChatHub;
  attach: ReturnType<typeof vi.fn<RpcChatHub["attach"]>>;
  startDetachedRun: ReturnType<typeof vi.fn>;
  attachments: AttachmentMock[];
  emit(event: unknown): void;
}

export function createHub(): HubMock {
  const attachments: AttachmentMock[] = [];
  let subscriber: ((event: unknown) => void) | undefined;
  const attach = vi.fn<RpcChatHub["attach"]>((_runtime, _agentId, _sessionId, next) => {
    subscriber = next;
    const attachment: AttachmentMock = {
      close: vi.fn(),
      ready: Promise.resolve(),
      sendMessage: vi.fn(async () => {}),
      retryLastTurn: vi.fn(async () => {}),
      withdrawLastTurn: vi.fn(async () => {}),
      abort: vi.fn(),
      resolveControlRequest: vi.fn(),
    };
    attachments.push(attachment);
    return attachment as unknown as ChatAttachment;
  });
  const startDetachedRun = vi.fn(async () => {});
  return {
    hub: { attach, startDetachedRun },
    attach,
    startDetachedRun,
    attachments,
    emit: (event) => subscriber?.(event),
  };
}

export function createChannel(attach: ChannelProvider["attach"] = () => () => {}) {
  const emits = new Set<BusEmit>();
  const detaches: Array<ReturnType<typeof vi.fn<() => void>>> = [];
  const provider: ChannelProvider = {
    attach: (emit) => {
      emits.add(emit);
      const counted = vi.fn(attach(emit));
      detaches.push(counted);
      return counted;
    },
  };
  const detachCalls = () => detaches.reduce((count, detach) => count + detach.mock.calls.length, 0);
  const emit = (event: Parameters<BusEmit>[0]) => {
    for (const listener of emits) listener(event);
  };
  return { provider, emits, detachCalls, emit };
}

const projectSchema = Type.Object({ projectId: Type.String(), value: Type.Optional(Type.String()) });

export function createFixture(options: { hub?: HubMock; attach?: ChannelProvider["attach"] } = {}) {
  const hub = options.hub ?? createHub();
  const sessions = {} as SessionsService;
  const debug = createChannel();
  const agent = createChannel(options.attach);
  const projectHandler = vi.fn((params: { projectId: string; value?: string }) => ({ params }));
  const seenConnections: unknown[] = [];
  const project = {
    handle: { sessions },
    rpc: {
      methods: new Map<string, RpcHandlerEntry>([
        [
          "probe.project",
          {
            params: projectSchema,
            handler: (params, conn) => {
              seenConnections.push(conn);
              return projectHandler(params as { projectId: string; value?: string });
            },
          },
        ],
      ]),
      channels: new Map<string, ChannelProvider>([["agent", agent.provider]]),
    },
  };
  const resolveProject = vi.fn((projectId: string) => (projectId === "p1" ? project : undefined));
  const resolveRegistry = (projectId: string) => resolveProject(projectId)?.rpc;
  const logger: RpcLogger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
  const dispatcher = new RpcDispatcher({
    appMethods: new Map<string, RpcHandlerEntry>([
      [
        "probe.echo",
        {
          params: Type.Object({ value: Type.Optional(Type.String()) }),
          handler: (params) => ({ value: (params as { value?: string }).value ?? null }),
        },
      ],
      [
        "probe.fail",
        {
          params: Type.Object({}),
          handler: () => {
            throw new Error("boom");
          },
        },
      ],
      [
        "probe.conflict",
        {
          params: Type.Object({}),
          handler: () => {
            throw new RpcAppError(102, "already running", { retry: false });
          },
        },
      ],
    ]),
    projectMethods: new Map([["probe.project", { params: projectSchema }]]),
    resolveProject: resolveRegistry,
    logger,
  });
  const connection: RpcConnectionHandlerOptions = {
    hub: hub.hub,
    resolveProject,
    bus: createRpcBusSource({
      appChannels: new Map([["debug", debug.provider]]),
      resolveProject: resolveRegistry,
    }),
    logger,
  };
  const raw: string[] = [];
  const handler = new RpcConnectionHandler({ send: (data) => void raw.push(data) }, dispatcher, connection);
  const frames = (): Frame[] => raw.map((frame) => JSON.parse(frame) as Frame);
  return {
    handler,
    hub,
    resolveProject,
    projectHandler,
    seenConnections,
    debug,
    agent,
    frames,
    receive: (payload: unknown) => handler.onMessage(Buffer.from(JSON.stringify(payload))),
  };
}

export type Fixture = ReturnType<typeof createFixture>;

export const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

let nextCallId = 0;

export async function call(h: Fixture, method: string, params?: Record<string, unknown>): Promise<Frame> {
  const id = (nextCallId += 1);
  h.receive({ type: "call", id, method, ...(params === undefined ? {} : { params }) });
  await flush();
  const frame = h.frames().find((candidate) => candidate.id === id);
  if (!frame) throw new Error(`no result frame for ${method}`);
  return frame;
}
