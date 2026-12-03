import type { Api, Model } from "@earendil-works/pi-ai";
import type { AgentProfile } from "../../types.js";
import { ModelNotConfiguredError } from "../../errors.js";
import { resolveModelWithFallback } from "./status.js";

export interface ModelResolver {
  resolveFor(profile: AgentProfile, defaultModel?: string): Model<Api> | undefined;
  resolveOrThrow(profile: AgentProfile, defaultModel?: string): Model<Api>;
}

export function createModelResolver(models: { resolveModelById(modelId: string): unknown }): ModelResolver {
  const resolveModelById = (modelId: string): Model<Api> => models.resolveModelById(modelId) as Model<Api>;

  const tryResolve = (profile: AgentProfile, defaultModel?: string): Model<Api> | undefined =>
    resolveModelWithFallback(profile, resolveModelById, defaultModel);

  return {
    resolveFor: tryResolve,
    resolveOrThrow(profile, defaultModel) {
      const model = tryResolve(profile, defaultModel);
      if (!model) throw new ModelNotConfiguredError();
      return model;
    },
  };
}
