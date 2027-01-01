import { vi, type Mock } from "vitest";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { OpenProjectHandle } from "../../host/open-project.js";
import type { AttachmentProcessor } from "../../services/session/attachments/index.js";
import type {
  ContextBlock,
  ContextProjector,
  PreviewTransform,
  Prioritized,
  SessionScope,
  StreamDecorator,
} from "../../services/session/events.js";
import type { ApprovalDecision, ApprovalGate, ApprovalRequest, AskGate, AskOutcome } from "../../services/session/gates.js";
import type { AgentProfile } from "../../types.js";

export interface FakeApproval extends ApprovalGate {
  request: Mock<(req: ApprovalRequest) => Promise<ApprovalDecision>>;
}

export interface FakeAsk extends AskGate {
  ask: Mock<AskGate["ask"]>;
}

export const approved = (): FakeApproval => ({ request: vi.fn(async () => ({ approved: true })) });

export const rejected = (reason?: string): FakeApproval => ({
  request: vi.fn(async () => ({ approved: false, reason })),
});

export const answered = (answer: string): FakeAsk => ({ ask: vi.fn(async () => ({ answer, timedOut: false })) });

export interface ScopeGates {
  readonly approval?: ApprovalGate;
  readonly ask?: AskGate;
  readonly toolNames?: readonly string[] | (() => readonly string[]);
  readonly supportsImageInput?: boolean | (() => boolean);
  readonly sessionId?: string;
}

export function fakeScope(profile: AgentProfile, gates: ScopeGates = {}): SessionScope {
  const source = gates.toolNames ?? [];
  const namesOf = typeof source === "function" ? source : () => source;
  const visionSource = gates.supportsImageInput ?? true;
  const supportsImageInput =
    typeof visionSource === "function" ? visionSource : () => visionSource;
  return Object.freeze({
    agentId: profile.id,
    sessionId: gates.sessionId ?? "probe-session",
    profile,
    approval: gates.approval ?? approved(),
    ask: gates.ask ?? ({ ask: vi.fn(async (): Promise<AskOutcome> => ({ timedOut: true })) } satisfies AskGate),
    toolNames: () => Object.freeze([...namesOf()]),
    supportsImageInput,
  });
}

const dispatch = (handle: OpenProjectHandle) => handle.ctx;

export async function collectTools(handle: OpenProjectHandle, scope: SessionScope): Promise<AgentTool[]> {
  const list: AgentTool[] = [];
  await dispatch(handle).parallel(handle.sessions, "agent/tools", scope, list);
  return list;
}

export async function collectFeatureTools(handle: OpenProjectHandle, scope: SessionScope): Promise<AgentTool[]> {
  const list: AgentTool[] = [];
  await dispatch(handle).parallel(handle.sessions, "agent/feature-tools", scope, list);
  return list;
}

export async function collectBlocks(handle: OpenProjectHandle, scope: SessionScope): Promise<ContextBlock[]> {
  const list: ContextBlock[] = [];
  await dispatch(handle).parallel(handle.sessions, "agent/context-blocks", scope, list);
  return list;
}

export async function collectDecorators(
  handle: OpenProjectHandle,
  scope: SessionScope,
): Promise<Prioritized<StreamDecorator>[]> {
  const list: Prioritized<StreamDecorator>[] = [];
  await dispatch(handle).parallel(handle.sessions, "agent/stream-decorators", scope, list);
  return list;
}

export async function collectProjectors(
  handle: OpenProjectHandle,
  scope: SessionScope,
): Promise<Prioritized<ContextProjector>[]> {
  const list: Prioritized<ContextProjector>[] = [];
  await dispatch(handle).parallel(handle.sessions, "agent/context-projectors", scope, list);
  return list;
}

export async function collectPreviews(
  handle: OpenProjectHandle,
  scope: SessionScope,
): Promise<Prioritized<PreviewTransform>[]> {
  const list: Prioritized<PreviewTransform>[] = [];
  await dispatch(handle).parallel(handle.sessions, "agent/preview-transforms", scope, list);
  return list;
}

export async function collectProcessors(handle: OpenProjectHandle, scope: SessionScope): Promise<AttachmentProcessor[]> {
  const list: AttachmentProcessor[] = [];
  await dispatch(handle).parallel(handle.sessions, "agent/attachment-processors", scope, list);
  return list;
}

export const toolByName = (tools: ReadonlyArray<AgentTool>, name: string): AgentTool => {
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`tool "${name}" was not contributed`);
  return tool;
};

export const blockKinds = (blocks: ReadonlyArray<ContextBlock>): string[] => blocks.map((block) => block.kind);
