import type { RpcClientFrame, RpcServerFrame } from "@spherse/contracts";

export type RpcCloseReason = "closed" | "failed" | "fatal";

export interface RpcCloseInfo {
  readonly reason: RpcCloseReason;
  readonly closeCode?: number;
}

export interface RpcTransport {
  connect(): Promise<void>;
  reconnect?(): Promise<void>;
  getCloseInfo?(): RpcCloseInfo | null;
  send(frame: RpcClientFrame): boolean | void;
  onFrame(handler: (frame: RpcServerFrame) => void): () => void;
  onClosed(handler: (info?: RpcCloseInfo) => void): () => void;
  onReopen?(handler: () => void): () => void;
  probe?(): void;
  close(): void;
}

