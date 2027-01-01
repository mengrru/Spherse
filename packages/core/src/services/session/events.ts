import type { AgentMessage, AgentToolResult, StreamFn } from "@earendil-works/pi-agent-core";
import type { SessionsService } from "../sessions/sessions-service.js";
import type { SessionEventWriter } from "../sessions/event-log.js";
import type { AttachmentProcessor } from "./attachments/index.js";
import type { ApprovalGate, AskGate } from "./gates.js";
import type { AnyAgentTool } from "./tool-types.js";
import type { AgentProfile } from "../../types.js";

export interface SessionScope {
  readonly agentId: string;
  readonly sessionId: string;
  readonly profile: AgentProfile;
  readonly approval: ApprovalGate;
  readonly ask: AskGate;
  toolNames(): readonly string[];
  supportsImageInput(): boolean;
}

export interface ContextBlock {
  readonly kind: string;
  readonly priority?: number;
  render(): string;
}

export interface Prioritized<T> {
  readonly priority?: number;
  readonly value: T;
}

export type StreamDecorator = (base: StreamFn) => StreamFn;

export type ContextProjector = (messages: readonly AgentMessage[]) => AgentMessage[];

export type PreviewTransform = (messages: readonly AgentMessage[]) => AgentMessage[];

export interface NamespaceToolSet {
  replaceNamespace(namespace: string, tools: readonly AnyAgentTool[]): void;
  toolsOf(namespace: string): readonly AnyAgentTool[];
  namespaces(): readonly string[];
}

export interface TurnStart {
  readonly tools: NamespaceToolSet;
  setContextRegion(kind: string, text: string | null): void;
}

export type TurnEventAppender = SessionEventWriter;

export interface SummarizeInput {
  readonly messages: readonly AgentMessage[];
  readonly maxTokens: number;
  readonly instruction: string;
  readonly signal?: AbortSignal;
}

export interface SummarizeOutcome {
  readonly text: string;
}

export interface TurnContextUsage {
  readonly currentTokens: number;
  readonly contextWindow: number | null;
  readonly systemPromptTokens: number;
  readonly toolSchemaTokens?: number;
  readonly maxOutputTokens: number | null;
}

export interface TurnMessageEntry {
  readonly seq: number;
  readonly message: AgentMessage;
}

export interface TurnEnd {
  readonly log: TurnEventAppender;
  readonly entries: readonly TurnMessageEntry[];
  readonly context: TurnContextUsage;
  summarize(input: SummarizeInput): Promise<SummarizeOutcome | null>;
}

export type CompactionMode = "post-turn" | "pre-turn" | "overflow";

export interface CompactionRequest extends TurnEnd {
  readonly mode: CompactionMode;
  readonly signal?: AbortSignal;
  readonly targetTailRatio?: number;
  readonly ignoreSeqs?: ReadonlySet<number>;
}

export interface ToolCallView {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: unknown;
}

export interface ToolResultView {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: unknown;
  readonly result: AgentToolResult<unknown>;
  readonly isError: boolean;
}

export interface ToolVeto {
  readonly block: true;
  readonly reason?: string;
}

export type ToolVetoNext = () => Promise<ToolVeto | undefined>;

declare module "cordis" {
  interface Events {
    "agent/tools"(this: SessionsService, scope: SessionScope, tools: AnyAgentTool[]): Promise<void> | void;
    "agent/feature-tools"(this: SessionsService, scope: SessionScope, tools: AnyAgentTool[]): Promise<void> | void;
    "agent/context-blocks"(this: SessionsService, scope: SessionScope, blocks: ContextBlock[]): Promise<void> | void;
    "agent/attachment-processors"(this: SessionsService, scope: SessionScope, list: AttachmentProcessor[]): Promise<void> | void;
    "agent/stream-decorators"(this: SessionsService, scope: SessionScope, list: Prioritized<StreamDecorator>[]): Promise<void> | void;
    "agent/context-projectors"(this: SessionsService, scope: SessionScope, list: Prioritized<ContextProjector>[]): Promise<void> | void;
    "agent/preview-transforms"(this: SessionsService, scope: SessionScope, list: Prioritized<PreviewTransform>[]): Promise<void> | void;
    "agent/turn/before"(this: SessionsService, scope: SessionScope, turn: TurnStart): Promise<void> | void;
    "agent/turn/after"(this: SessionsService, scope: SessionScope, turn: TurnEnd): Promise<void> | void;
    "agent/context/compact"(this: SessionsService, scope: SessionScope, request: CompactionRequest): Promise<void> | void;
    "agent/reload"(this: SessionsService, scope: SessionScope): Promise<void> | void;
    "agent/tool/before"(this: SessionsService, scope: SessionScope, call: ToolCallView, next: ToolVetoNext): Promise<ToolVeto | undefined>;
    "agent/tool/after"(this: SessionsService, scope: SessionScope, result: ToolResultView): Promise<void> | void;
  }
}
