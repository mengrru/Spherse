import type { Agent, AgentMessage, AgentTool, StreamFn } from "@earendil-works/pi-agent-core";
import type { AgentProfile } from "../../types.js";
import type { ApprovalGate, AskGate } from "./gates.js";
import type { AttachmentProcessor } from "./attachments/index.js";
import type { SessionEventWriter } from "../sessions/event-log.js";

export interface ContextBlock {
  readonly kind: string;
  render(): string;
}

export type StreamDecorator = (base: StreamFn) => StreamFn;

export type ContextProjector = (messages: readonly AgentMessage[]) => AgentMessage[];

export type PreviewTransform = (messages: readonly AgentMessage[]) => AgentMessage[];

export interface TurnHooks {
  beforeTurn?(agent: Agent): Promise<void>;
  afterTurn?(agent: Agent, eventLog: SessionEventWriter): Promise<void>;
  onReload?(): void;
}

export interface SessionAssemblyScope {
  readonly agentId: string;
  readonly sessionId: string;
  readonly profile: AgentProfile;
  readonly approval: ApprovalGate | undefined;
  readonly ask: AskGate;
}

export interface Contributions {
  readonly tools: readonly AgentTool[];
  readonly featureTools: readonly AgentTool[];
  readonly blocks: readonly ContextBlock[];
  readonly attachmentProcessors: readonly AttachmentProcessor[];
  readonly streamDecorators: readonly StreamDecorator[];
  readonly contextProjectors: readonly ContextProjector[];
  readonly previewTransforms: readonly PreviewTransform[];
}

const NOTHING: readonly never[] = Object.freeze([]);

export const EMPTY_CONTRIBUTIONS: Contributions = Object.freeze({
  tools: NOTHING,
  featureTools: NOTHING,
  blocks: NOTHING,
  attachmentProcessors: NOTHING,
  streamDecorators: NOTHING,
  contextProjectors: NOTHING,
  previewTransforms: NOTHING,
});

export const EMPTY_TURN_HOOKS: TurnHooks = Object.freeze({});

export function collectContributions(_scope: SessionAssemblyScope): Promise<Contributions> {
  return Promise.resolve(EMPTY_CONTRIBUTIONS);
}

export function selectTools(tools: readonly AgentTool[], whitelist: readonly string[]): AgentTool[] {
  const byName = new Map(tools.map((tool) => [tool.name, tool] as const));
  return whitelist.flatMap((name) => {
    const tool = byName.get(name);
    return tool ? [tool] : [];
  });
}
