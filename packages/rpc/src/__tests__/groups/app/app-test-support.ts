import { vi } from "vitest";
import { createAgentHost, type AgentHost } from "@spherse/core";
import type { RpcCallFrame, RpcResultFrame, RpcServerFrame } from "@spherse/contracts";
import {
  RpcAppError,
  RpcDispatcher,
  type RpcConnectionState,
  type RpcLogger,
} from "../../../host/index.js";
import type { ChatAttachment } from "../../../host/ports.js";
import { attachAppRpc, type RpcRegistry } from "../../../registry/index.js";
import type { AttachAppRpcOptions } from "../../../registry/attach.js";

const silentLogger: RpcLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

export const notSubscribed: RpcConnectionState = { chatAttachment: () => undefined };

export interface AppHarness {
  host: AgentHost;
  rpc: RpcRegistry;
  readonly resolved: readonly string[];
  call(method: string, params?: unknown, conn?: RpcConnectionState): Promise<RpcResultFrame>;
}

export interface AppHarnessPool {
  newHost(): Promise<AgentHost>;
  attach(host: AgentHost, options: AttachAppRpcOptions): Promise<AppHarness>;
  create(options: AttachAppRpcOptions): Promise<AppHarness>;
  disposeAll(): Promise<void>;
}

export function appHarnessPool(): AppHarnessPool {
  const hosts: AgentHost[] = [];

  async function newHost(): Promise<AgentHost> {
    const host = await createAgentHost();
    hosts.push(host);
    return host;
  }

  async function attach(host: AgentHost, options: AttachAppRpcOptions): Promise<AppHarness> {
    const rpc = await attachAppRpc(host.ctx, options);
    const resolved: string[] = [];
    const dispatcher = new RpcDispatcher({
      appMethods: rpc.methods,
      projectMethods: new Map(),
      resolveProject: (projectId: string) => {
        resolved.push(projectId);
        throw new RpcAppError(100, `Unknown project: ${projectId}`);
      },
      logger: silentLogger,
    });
    let nextId = 0;
    return {
      host,
      rpc,
      resolved,
      async call(method, params, conn = notSubscribed) {
        const id = (nextId += 1);
        const frames: RpcServerFrame[] = [];
        const frame: RpcCallFrame = {
          type: "call",
          id,
          method,
          ...(params === undefined ? {} : { params: params as Record<string, unknown> }),
        };
        await dispatcher.dispatchCall(frame, (sent) => frames.push(sent), conn);
        if (frames.length !== 1) {
          throw new Error(`expected one result frame for ${method}, got ${frames.length}`);
        }
        return frames[0] as RpcResultFrame;
      },
    };
  }

  return {
    newHost,
    attach,
    async create(options) {
      return attach(await newHost(), options);
    },
    async disposeAll() {
      for (const host of hosts.splice(0)) await host.dispose();
    },
  };
}

export function subscribedConn(ready: Promise<void> = Promise.resolve()) {
  const attachment = {
    ready,
    sendMessage: vi.fn(async (_content: string, _attachments?: unknown[], _clientId?: string) => {}),
    retryLastTurn: vi.fn(async () => {}),
    withdrawLastTurn: vi.fn(async () => {}),
    abort: vi.fn(),
    resolveControlRequest: vi.fn(),
    close: vi.fn(),
  };
  const chatAttachment = vi.fn(
    (_projectId: string, _agentId: string, _sessionId: string): ChatAttachment | undefined =>
      attachment as unknown as ChatAttachment,
  );
  return { conn: { chatAttachment }, attachment, chatAttachment };
}
