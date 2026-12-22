import type { RpcClientFrame, RpcServerFrame } from "@spherse/contracts";
import type { RpcTransport } from "@spherse/rpc";
import { isWorkerEnvelopeFromWorker } from "../worker/protocol.js";

export function unwrapRpcServerFrame(data: unknown): RpcServerFrame | null {
  if (!isWorkerEnvelopeFromWorker(data) || data.ch !== "rpc") return null;
  const raw = data.frame;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as RpcServerFrame;
    } catch {
      return null;
    }
  }
  return raw;
}

export class MessagePortTransport implements RpcTransport {
  private readonly frameHandlers = new Set<(frame: RpcServerFrame) => void>();
  private readonly closedHandlers = new Set<() => void>();
  connected = false;

  constructor(private readonly port: MessagePort) {}

  async connect(): Promise<void> {
    if (!this.connected) {
      this.port.onmessage = (ev: MessageEvent) => {
        const frame = unwrapRpcServerFrame(ev.data);
        if (!frame) return;
        for (const handler of this.frameHandlers) handler(frame);
      };
      this.connected = true;
    }
  }

  send(frame: RpcClientFrame): void {
    this.port.postMessage({ ch: "rpc", frame });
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
    this.connected = false;
    for (const handler of this.closedHandlers) handler();
  }
}
