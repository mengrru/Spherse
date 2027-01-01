import type { SessionsService } from "@spherse/core";
import type { TSchema } from "@sinclair/typebox";

export interface RpcLogger {
  debug(obj: unknown, msg?: string): void;
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

export interface ChatMessageAttachment {
  type: string;
  path: string;
  mimeType: string;
  name?: string;
  size?: number;
  width?: number;
  height?: number;
}

export type ControlRequestDecision =
  | { approved: boolean; reason?: string }
  | { answer?: string; timedOut: boolean };

export interface ChatAttachment {
  ready: Promise<void>;
  sendMessage(content: string, attachments?: ChatMessageAttachment[], clientId?: string): Promise<void>;
  retryLastTurn(): Promise<void>;
  withdrawLastTurn(): Promise<void>;
  abort(): void;
  resolveControlRequest(requestId: string, decision: ControlRequestDecision): Promise<void> | void;
  close(): void;
}

export interface RpcChatHub {
  attach(
    runtime: SessionsService,
    agentId: string,
    sessionId: string,
    subscriber: (event: unknown) => void,
    options?: { since?: number },
  ): ChatAttachment;
  startDetachedRun(
    runtime: SessionsService,
    agentId: string,
    sessionId: string,
    content: string,
  ): Promise<void>;
}

export interface RpcBusEvent {
  type: string;
  payload: unknown;
}

export interface RpcBusSource {
  attach(
    projectId: string,
    channel: string,
    emit: (event: RpcBusEvent) => void,
  ): { detach: () => void };
}

export interface RpcProjectInfo {
  id: string;
  name: string;
  rootPath: string;
  lastOpened?: string;
}

export interface RpcHandlerEntry {
  params: TSchema;
  handler(params: unknown, conn: RpcConnectionState): unknown;
}

export interface RpcConnectionState {
  chatAttachment(projectId: string, agentId: string, sessionId: string): ChatAttachment | undefined;
}
