import { Type, type Static } from "@sinclair/typebox";
import type {
  AgentMessage,
  AssistantMessage,
  ToolResultMessage,
} from "@spherse/core";
import { parseContract } from "./common.js";
import {
  agentMessageSchema,
  assistantMessageSchema,
  toolResultMessageSchema,
} from "./messages.js";

export enum ErrorEventCode {
  ModelNotConfigured = "MODEL_NOT_CONFIGURED",
  Auth = "AUTH_ERROR",
  InsufficientCredits = "INSUFFICIENT_CREDITS",
  RuntimeClosed = "RUNTIME_CLOSED",
  SessionNotFound = "SESSION_NOT_FOUND",
  SessionBusy = "SESSION_BUSY",
  Permanent = "PERMANENT",
  Transient = "TRANSIENT",
}

const agentMessage = Type.Unsafe<AgentMessage>(agentMessageSchema);
const assistantMessage = Type.Unsafe<AssistantMessage>(assistantMessageSchema);
const toolResultMessage = Type.Unsafe<ToolResultMessage>(toolResultMessageSchema);
const toolArgs = Type.Unsafe<Record<string, unknown>>(Type.Unknown());

export const chatSessionEvent = Type.Union([
  Type.Object({
    type: Type.Literal("turn/start"),
    seq: Type.Integer(),
    time: Type.Integer(),
    data: Type.Object({}),
  }),
  Type.Object({
    type: Type.Literal("turn/end"),
    seq: Type.Integer(),
    time: Type.Integer(),
    data: Type.Object({
      reason: Type.Union([
        Type.Literal("completed"),
        Type.Literal("aborted"),
        Type.Literal("error"),
      ]),
    }),
  }),
  Type.Object({
    type: Type.Literal("user/message"),
    seq: Type.Integer(),
    time: Type.Integer(),
    data: Type.Object({
      message: agentMessage,
      source: Type.Optional(Type.Literal("triggered")),
      triggerName: Type.Optional(Type.String()),
    }),
  }),
  Type.Object({
    type: Type.Literal("assistant/message"),
    seq: Type.Integer(),
    time: Type.Integer(),
    data: Type.Object({ message: assistantMessage }),
  }),
  Type.Object({
    type: Type.Literal("tool/result"),
    seq: Type.Integer(),
    time: Type.Integer(),
    data: Type.Object({ message: toolResultMessage }),
  }),
  Type.Object({
    type: Type.Literal("compaction/applied"),
    seq: Type.Integer(),
    time: Type.Integer(),
    data: Type.Object({
      anchorSeq: Type.Integer(),
      digestContent: Type.String(),
      excludedSeqs: Type.Array(Type.Integer()),
      digestSource: Type.Optional(
        Type.Union([Type.Literal("llm"), Type.Literal("mechanical")]),
      ),
    }),
  }),
  Type.Object({
    type: Type.Literal("turn/retried"),
    seq: Type.Integer(),
    time: Type.Integer(),
    data: Type.Object({ abandonedSeqs: Type.Array(Type.Integer()) }),
  }),
  Type.Object({
    type: Type.Literal("turn/withdrawn"),
    seq: Type.Integer(),
    time: Type.Integer(),
    data: Type.Object({ seq: Type.Integer() }),
  }),
  Type.Object({
    type: Type.Literal("control/requested"),
    seq: Type.Integer(),
    time: Type.Integer(),
    data: Type.Object({
      requestId: Type.String(),
      kind: Type.Union([Type.Literal("approval"), Type.Literal("question")]),
      toolCallId: Type.String(),
      toolName: Type.String(),
      args: Type.Unknown(),
    }),
  }),
  Type.Object({
    type: Type.Literal("control/resolved"),
    seq: Type.Integer(),
    time: Type.Integer(),
    data: Type.Object({
      requestId: Type.String(),
      kind: Type.Union([Type.Literal("approval"), Type.Literal("question")]),
      approved: Type.Optional(Type.Boolean()),
      reason: Type.Optional(Type.String()),
      answer: Type.Optional(Type.String()),
      timedOut: Type.Optional(Type.Boolean()),
      aborted: Type.Optional(Type.Boolean()),
    }),
  }),
]);

const chatServerEvent = Type.Union([
  Type.Object({
    type: Type.Literal("session_ready"),
    lastSeq: Type.Integer(),
    replay: Type.Boolean(),
    running: Type.Boolean(),
  }),
  Type.Object({
    type: Type.Literal("replay_events"),
    events: Type.Array(chatSessionEvent),
  }),
  Type.Object({ type: Type.Literal("replay_done") }),
  Type.Object({
    type: Type.Literal("session_event"),
    event: chatSessionEvent,
    clientId: Type.Optional(Type.String()),
  }),
  Type.Object({
    type: Type.Literal("assistant_stream"),
    streamId: Type.String(),
    text: Type.String(),
  }),
  Type.Object({
    type: Type.Literal("tool_start"),
    toolCallId: Type.String(),
    toolName: Type.String(),
    args: toolArgs,
  }),
  Type.Object({
    type: Type.Literal("tool_update"),
    toolCallId: Type.String(),
    toolName: Type.String(),
    args: toolArgs,
    partialResult: Type.Unknown(),
  }),
  Type.Object({
    type: Type.Literal("error"),
    message: Type.String(),
    code: Type.Optional(Type.Enum(ErrorEventCode)),
  }),
]);

export const schemas = {
  chatServerEvent,
  chatSessionEvent,
} as const;

export type ChatServerEvent = Static<typeof chatServerEvent>;
export type ChatSessionEvent = Static<typeof chatSessionEvent>;

export function parseChatServerEvent(payload: unknown): ChatServerEvent {
  return parseContract(chatServerEvent, payload);
}

export function parseChatSessionEvent(payload: unknown): ChatSessionEvent {
  return parseContract(chatSessionEvent, payload);
}
