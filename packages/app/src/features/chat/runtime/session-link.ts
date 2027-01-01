import type { ProjectRpcClient } from "../../../lib/rpc/typed";
import type { WsConnectionStateChange } from "../../../lib/ws/ws-connection";
import type { DecodedFrame } from "./decode";

export interface SessionOutboundAttachment {
  type: string;
  path: string;
  mimeType: string;
  name?: string;
  size?: number;
  width?: number;
  height?: number;
}

export type SessionOutboundMessage =
  | { type: "message"; content: string; clientId?: string; attachments?: SessionOutboundAttachment[] }
  | { type: "retry" }
  | { type: "withdraw" }
  | { type: "abort" }
  | { type: "resolve_control_request"; requestId: string; kind: "approval"; approved: boolean; reason?: string }
  | { type: "resolve_control_request"; requestId: string; kind: "question"; answer: string };

export interface SessionLinkParams {
  rpc: ProjectRpcClient;
  baseUrl: string;
  projectId: string;
  agentId: string;
  sessionId: string;
  accessToken: string | null;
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
  send(message: SessionOutboundMessage): boolean;
  dispose(): void;
  isOpen(): boolean;
}
