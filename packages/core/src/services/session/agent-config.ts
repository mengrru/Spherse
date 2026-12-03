import type { Agent, StreamFn } from "@earendil-works/pi-agent-core";
import type { AgentProfile, SamplingParams, ThinkingLevel } from "../../types.js";
import { NotFoundError } from "../../errors.js";
import type { AgentsService } from "../agents/agents-service.js";
import type { ModelsService } from "../models/models-service.js";
import type { RunConfigSource } from "../sessions/run-config.js";
import { composeSessionStream, type SessionStream } from "./assembly.js";
import type { Contributions } from "./contributions.js";
import { createModelResolver, type ModelResolver } from "./model-resolver.js";

export interface AgentConfigDeps {
  readonly agentId: string;
  readonly agents: AgentsService;
  readonly models: ModelsService;
  readonly runConfig: RunConfigSource;
}

export class AgentConfig {
  private readonly resolver: ModelResolver;
  private baseStreamFn: StreamFn | undefined;

  constructor(
    private readonly agent: Agent,
    private readonly deps: AgentConfigDeps,
  ) {
    this.resolver = createModelResolver(deps.models);
  }

  get baseStream(): StreamFn | undefined {
    return this.baseStreamFn;
  }

  profile(): AgentProfile | null {
    return this.deps.agents.get(this.deps.agentId)?.getProfile() ?? null;
  }

  adoptStream(stream: SessionStream): void {
    this.baseStreamFn = stream.base;
    this.agent.streamFunction = stream.decorated;
  }

  recomposeStream(sampling: SamplingParams | undefined, contributions: Contributions): void {
    this.adoptStream(composeSessionStream(this.deps.models, sampling, contributions));
  }

  ensureModel(): void {
    const profile = this.profile();
    if (!profile) throw new NotFoundError(`Agent "${this.deps.agentId}" not found`);
    this.agent.state.model = this.resolver.resolveOrThrow(profile, this.deps.runConfig.current().defaultModel);
  }

  applyDefaultModel(globalDefaultModel: string | undefined): void {
    const profile = this.profile();
    if (!profile) return;
    const resolved = this.resolver.resolveFor(profile, globalDefaultModel);
    if (!resolved) return;
    const current = this.agent.state.model;
    if (current?.id !== resolved.id || current?.provider !== resolved.provider) {
      this.agent.state.model = resolved;
    }
  }

  applyThinkingLevel(thinkingLevel: ThinkingLevel | undefined): void {
    const next = this.profile()?.thinkingLevel ?? thinkingLevel ?? "medium";
    if (this.agent.state.thinkingLevel !== next) {
      this.agent.state.thinkingLevel = next;
    }
  }
}
