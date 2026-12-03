import { vi } from "vitest";
import type { RpcClientFrame, RpcServerFrame } from "@spherse/contracts";
import { RpcClient, type RpcTransport } from "@spherse/rpc";

export class FakeRpcTransport implements RpcTransport {
  sent: RpcClientFrame[] = [];
  frameHandlers = new Set<(frame: RpcServerFrame) => void>();
  closedHandlers = new Set<() => void>();
  reopenHandlers = new Set<() => void>();
  connect = async () => {};
  close = () => {};
  probe = vi.fn();
  private readonly autoAckSubscriptions: boolean;

  constructor(autoAckSubscriptions = false) {
    this.autoAckSubscriptions = autoAckSubscriptions;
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

  onClosed(handler: () => void): () => void {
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
    for (const handler of this.reopenHandlers) handler();
  }

  emitClosed(): void {
    for (const handler of this.closedHandlers) handler();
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
