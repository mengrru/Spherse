import { vi } from "vitest";
import { MAX_FILE_ATTACHMENT_BYTES, type RpcClientFrame, type RpcServerFrame } from "@spherse/contracts";
import { RpcClient, type RpcCloseInfo, type RpcMethodMap, type RpcTransport } from "@spherse/rpc";
import type { ResourceClient } from "../lib/rpc/resource-client";
import type {
  GlobalRpcClient,
  ProjectRpcClient,
  ProjectRpcMethod,
  ProjectRpcParams,
} from "../lib/rpc/typed";

export type MockProjectRpcHandlers = {
  [M in ProjectRpcMethod]?: (
    params: ProjectRpcParams<M>,
  ) => Promise<RpcMethodMap[M]["result"]> | RpcMethodMap[M]["result"];
};

export type MockGlobalRpcHandlers = {
  [M in keyof RpcMethodMap]?: (
    params: RpcMethodMap[M]["params"],
  ) => Promise<RpcMethodMap[M]["result"]> | RpcMethodMap[M]["result"];
};

export function createMockProjectRpc(
  handlers: MockProjectRpcHandlers = {},
  projectId = "p1",
): ProjectRpcClient & { call: ReturnType<typeof vi.fn> } {
  const call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    const fn = (handlers as Record<string, ((p: unknown) => unknown) | undefined>)[method];
    if (!fn) throw new Error(`Unmocked project RPC method: ${method}`);
    return fn(params ?? {});
  });
  return { projectId, call } as unknown as ProjectRpcClient & { call: ReturnType<typeof vi.fn> };
}

export function createMockGlobalRpc(
  handlers: MockGlobalRpcHandlers = {},
): GlobalRpcClient & { call: ReturnType<typeof vi.fn> } {
  const call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    const fn = (handlers as Record<string, ((p: unknown) => unknown) | undefined>)[method];
    if (!fn) throw new Error(`Unmocked global RPC method: ${method}`);
    return fn(params ?? {});
  });
  return { call } as unknown as GlobalRpcClient & { call: ReturnType<typeof vi.fn> };
}

export function createMockResourceClient(
  overrides: Partial<ResourceClient> = {},
): ResourceClient {
  return {
    baseUrl: "http://localhost:53972",
    accessToken: null,
    maxFileAttachmentBytes: MAX_FILE_ATTACHMENT_BYTES,
    getPreviewUrl: vi.fn((p: string, v?: number) =>
      v !== undefined ? `http://localhost:53972/preview/${p}?v=${v}` : `http://localhost:53972/preview/${p}`,
    ),
    downloadFile: vi.fn(async () => new Blob()),
    uploadFile: vi.fn(async () => ({ path: "file.txt", bytes: 0, renamed: false })),
    uploadAttachment: vi.fn(async (_blob, meta) =>
      meta?.kind === "file"
        ? {
            type: "file" as const,
            path: ".spherse/attachments/a.pdf",
            mimeType: "application/pdf",
            name: meta.filename ?? "a.pdf",
            bytes: 10,
          }
        : {
            type: "image" as const,
            path: ".spherse/attachments/a.png",
            mimeType: "image/png",
            bytes: 10,
          },
    ),
    uploadAttachedImage: vi.fn(async () => ({
      type: "image" as const,
      path: ".spherse/attachments/a.png",
      mimeType: "image/png",
      bytes: 10,
    })),
    ...overrides,
  };
}

export class FakeRpcTransport implements RpcTransport {
  sent: RpcClientFrame[] = [];
  frameHandlers = new Set<(frame: RpcServerFrame) => void>();
  closedHandlers = new Set<(info?: RpcCloseInfo) => void>();
  reopenHandlers = new Set<() => void>();
  closeInfo: RpcCloseInfo | null = null;
  connect = vi.fn(async () => {});
  reconnect = vi.fn(async () => {
    this.closeInfo = null;
  });
  close = vi.fn();
  probe = vi.fn();
  private readonly autoAckSubscriptions: boolean;

  constructor(autoAckSubscriptions = false) {
    this.autoAckSubscriptions = autoAckSubscriptions;
  }

  getCloseInfo(): RpcCloseInfo | null {
    return this.closeInfo;
  }

  send(frame: RpcClientFrame): void {
    this.sent.push(frame);
    if (this.autoAckSubscriptions && frame.type === "sub") {
      const id = frame.id;
      queueMicrotask(() => this.emit({ type: "snapshot", id, events: [] }));
    }
  }

  onFrame(handler: (frame: RpcServerFrame) => void): () => void {
    this.frameHandlers.add(handler);
    return () => this.frameHandlers.delete(handler);
  }

  onClosed(handler: (info?: RpcCloseInfo) => void): () => void {
    this.closedHandlers.add(handler);
    return () => this.closedHandlers.delete(handler);
  }

  onReopen(handler: () => void): () => void {
    this.reopenHandlers.add(handler);
    return () => this.reopenHandlers.delete(handler);
  }

  emit(frame: RpcServerFrame): void {
    for (const handler of this.frameHandlers) handler(frame);
  }

  emitReopen(): void {
    this.closeInfo = null;
    for (const handler of this.reopenHandlers) handler();
  }

  emitClosed(info?: RpcCloseInfo): void {
    this.closeInfo = info ?? { reason: "closed" };
    for (const handler of this.closedHandlers) handler(info);
  }
}

export interface FakeRpc {
  transport: FakeRpcTransport;
  client: RpcClient;
}

let current: FakeRpc | null = null;

export function installFakeRpc(options: { autoAckSubscriptions?: boolean } = {}): FakeRpc {
  const transport = new FakeRpcTransport(options.autoAckSubscriptions ?? false);
  current = { transport, client: new RpcClient(transport) };
  return current;
}

export function currentFakeRpc(): FakeRpc {
  if (!current) throw new Error("fake rpc not installed");
  return current;
}

export async function mockSharedRpcClient(importOriginal: () => Promise<unknown>): Promise<Record<string, unknown>> {
  return {
    ...((await importOriginal()) as Record<string, unknown>),
    getSharedRpcClient: () => currentFakeRpc().client,
  };
}
