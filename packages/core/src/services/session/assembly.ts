import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { Context } from "../../cordis.js";
import { ConflictError } from "../../errors.js";
import type { AgentProfile, SamplingParams } from "../../types.js";
import { createBaseStreamFn, decorateStreamFn } from "../../bridge/stream.js";
import type { AccessService } from "../access/access-service.js";
import type { ModelsService } from "../models/models-service.js";
import type { ProjectService } from "../project/project-service.js";
import type { SessionsService } from "../sessions/sessions-service.js";
import type { AttachmentProcessor } from "./attachments/index.js";
import { autoApprovalGate, createApprovalGate } from "./approval-gate.js";
import { createAskGate } from "./ask-gate.js";
import type { SessionControlBus } from "./control-bus.js";
import type { Contributions } from "./contributions.js";
import type {
  ContextBlock,
  ContextProjector,
  Prioritized,
  PreviewTransform,
  SessionScope,
  StreamDecorator,
} from "./events.js";
import { buildSystemPrompt } from "./prompt-blocks.js";
import type { AnyAgentTool } from "./tool-types.js";

export const DEFAULT_CONTRIBUTION_PRIORITY = 100;

const NOTHING: readonly never[] = Object.freeze([]);

export interface SessionScopeSeed {
  readonly agentId: string;
  readonly sessionId: string;
  readonly profile: AgentProfile;
  readonly controlBus: SessionControlBus;
}

export interface ModelInputLike {
  readonly input?: readonly string[];
}

export interface ScopedSession {
  readonly scope: SessionScope;
  resolveToolNames(names: readonly string[]): void;
  bindModel(getModel: () => ModelInputLike | undefined): void;
}

export function createSessionScope(seed: SessionScopeSeed): ScopedSession {
  const { agentId, sessionId, profile, controlBus } = seed;
  let names: readonly string[] = NOTHING;
  let getModel: () => ModelInputLike | undefined = () => undefined;
  const scope: SessionScope = Object.freeze({
    agentId,
    sessionId,
    profile,
    approval: profile.yolo ? autoApprovalGate() : createApprovalGate(controlBus),
    ask: createAskGate(controlBus),
    toolNames: () => names,
    supportsImageInput: () => Boolean(getModel()?.input?.includes("image")),
  });
  return {
    scope,
    resolveToolNames: (next) => {
      names = Object.freeze([...next].sort());
    },
    bindModel: (resolver) => {
      getModel = resolver;
    },
  };
}

export interface AssemblyInput {
  readonly ctx: Context;
  readonly sessions: SessionsService;
  readonly scoped: ScopedSession;
  readonly profile: AgentProfile;
  readonly sessionId: string;
  readonly project: ProjectService;
  readonly access: AccessService;
  readonly log: Context["logger"];
}

export interface AssemblyResult {
  readonly contributions: Contributions;
  readonly systemPrompt: string;
  readonly tools: readonly AnyAgentTool[];
}

type ContributionEvent =
  | "agent/tools"
  | "agent/feature-tools"
  | "agent/context-blocks"
  | "agent/attachment-processors"
  | "agent/stream-decorators"
  | "agent/context-projectors"
  | "agent/preview-transforms";

function comparePriority(left: Prioritized<unknown>, right: Prioritized<unknown>): number {
  return (left.priority ?? DEFAULT_CONTRIBUTION_PRIORITY) - (right.priority ?? DEFAULT_CONTRIBUTION_PRIORITY);
}

function compareName(left: { readonly name: string }, right: { readonly name: string }): number {
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
}

function ordered<T>(list: readonly Prioritized<T>[]): T[] {
  return [...list].sort(comparePriority).map((entry) => entry.value);
}

function findDuplicate(names: Iterable<string>): string | undefined {
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) return name;
    seen.add(name);
  }
  return undefined;
}

function mountTools(contributed: readonly AnyAgentTool[], whitelist: readonly string[]): AnyAgentTool[] {
  const duplicate = findDuplicate(contributed.map((tool) => tool.name));
  if (duplicate !== undefined) {
    throw new ConflictError(`Tool "${duplicate}" is contributed more than once by agent/tools`);
  }
  const byName = new Map(contributed.map((tool) => [tool.name, tool] as const));
  return [...new Set(whitelist)].flatMap((name) => {
    const tool = byName.get(name);
    return tool ? [tool] : [];
  });
}

function mergeFeatureTools(
  contributed: readonly AnyAgentTool[],
  mounted: readonly AnyAgentTool[],
  log: Context["logger"],
): AnyAgentTool[] {
  const duplicate = findDuplicate(contributed.map((tool) => tool.name));
  if (duplicate !== undefined) {
    throw new ConflictError(`Feature tool "${duplicate}" is contributed more than once by agent/feature-tools`);
  }
  const taken = new Set(mounted.map((tool) => tool.name));
  return [...contributed].sort(compareName).filter((tool) => {
    if (!taken.has(tool.name)) return true;
    log.warn('feature tool "%s" collides with a mounted tool; skipping', tool.name);
    return false;
  });
}

function mergeProcessors(contributed: readonly AttachmentProcessor[]): readonly AttachmentProcessor[] {
  const duplicate = findDuplicate(contributed.map((processor) => processor.type));
  if (duplicate !== undefined) {
    throw new ConflictError(`Attachment processor "${duplicate}" is contributed more than once by agent/attachment-processors`);
  }
  return [...contributed];
}

function listenerFailure(log: Context["logger"], name: ContributionEvent, err: unknown): void {
  if (!(err instanceof AggregateError)) throw err;
  for (const cause of err.errors) {
    log.warn(cause, 'listener of event "%s" failed; contributions pushed before the failure are kept', name);
  }
}

export async function assembleSession(input: AssemblyInput): Promise<AssemblyResult> {
  const { ctx, sessions, scoped, profile, sessionId, project, access, log } = input;
  const { scope, resolveToolNames } = scoped;
  const dispatch = async (name: ContributionEvent, run: () => Promise<void>): Promise<void> => {
    try {
      await run();
    } catch (err) {
      listenerFailure(log, name, err);
    }
  };

  const contributedTools: AnyAgentTool[] = [];
  await dispatch("agent/tools", () => ctx.parallel(sessions, "agent/tools", scope, contributedTools));
  resolveToolNames(contributedTools.map((tool) => tool.name));
  const mounted = mountTools(contributedTools, profile.tools ?? []);

  const contributedFeatures: AnyAgentTool[] = [];
  await dispatch("agent/feature-tools", () =>
    ctx.parallel(sessions, "agent/feature-tools", scope, contributedFeatures),
  );
  const tools = [...mounted, ...mergeFeatureTools(contributedFeatures, mounted, log)];

  const blocks: ContextBlock[] = [];
  await dispatch("agent/context-blocks", () => ctx.parallel(sessions, "agent/context-blocks", scope, blocks));

  const processors: AttachmentProcessor[] = [];
  await dispatch("agent/attachment-processors", () =>
    ctx.parallel(sessions, "agent/attachment-processors", scope, processors),
  );

  const decorators: Prioritized<StreamDecorator>[] = [];
  await dispatch("agent/stream-decorators", () =>
    ctx.parallel(sessions, "agent/stream-decorators", scope, decorators),
  );

  const projectors: Prioritized<ContextProjector>[] = [];
  await dispatch("agent/context-projectors", () =>
    ctx.parallel(sessions, "agent/context-projectors", scope, projectors),
  );

  const previews: Prioritized<PreviewTransform>[] = [];
  await dispatch("agent/preview-transforms", () =>
    ctx.parallel(sessions, "agent/preview-transforms", scope, previews),
  );

  const systemPrompt = await buildSystemPrompt({
    profile,
    sessionId,
    blocks,
    project,
    access,
    defaultPriority: DEFAULT_CONTRIBUTION_PRIORITY,
    onRenderError: (err, block) => log.warn(err, 'context block "%s" failed to render; skipping', block.kind),
  });

  return {
    contributions: Object.freeze({
      tools: Object.freeze(tools),
      attachmentProcessors: Object.freeze(mergeProcessors(processors)),
      streamDecorators: Object.freeze(ordered(decorators)),
      contextProjectors: Object.freeze(ordered(projectors)),
      previewTransforms: Object.freeze(ordered(previews).reverse()),
    }),
    systemPrompt,
    tools,
  };
}

export interface SessionStream {
  readonly base: StreamFn;
  readonly decorated: StreamFn;
}

export function composeSessionStream(
  models: ModelsService,
  sampling: SamplingParams | undefined,
  contributions: Contributions,
): SessionStream {
  const base = createBaseStreamFn(models, sampling);
  return { base, decorated: decorateStreamFn(base, contributions.streamDecorators) };
}
