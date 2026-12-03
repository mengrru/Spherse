import type { ChatClientMessage } from "@spherse/contracts";
import type { ApiClient } from "../../../lib/api";
import type { WsConnectionStateChange } from "../../../lib/ws/ws-connection";
import type { DecodedFrame } from "./decode";

export interface SessionLinkParams {
  client: ApiClient;
  baseUrl: string;
  projectId: string;
  agentId: string;
  sessionId: string;
  accessToken: string | null;
  initialMessage?: string;
}

export interface SessionLinkHandlers {
  onOpen(since: number | undefined): void;
  onClose(): void;
  onStateChange(change: WsConnectionStateChange): void;
  onFrame(frame: DecodedFrame): void;
  getSince(): number | undefined;
  isAttached(): boolean;
}

export interface SessionLink {
  connect(): void;
  reconnect(): void;
  probe(): void;
  send(message: ChatClientMessage): boolean;
  dispose(): void;
  isOpen(): boolean;
}
