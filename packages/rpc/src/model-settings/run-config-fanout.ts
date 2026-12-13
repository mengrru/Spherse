import type { ProjectRunConfig, SamplingParams, SessionsService, ThinkingLevel } from "@spherse/core";
import type { RpcLogger } from "../host/index.js";

export type RunConfigDefaults = ProjectRunConfig;

export interface RunConfigChange {
  defaultModel: string;
  sampling?: SamplingParams;
  thinkingLevel?: ThinkingLevel;
}

export interface RunConfigFanout {
  onRunConfigChange(next: RunConfigChange): void;
  defaults(): RunConfigDefaults;
}

export interface RunConfigFanoutOptions {
  listProjects: () => Iterable<{ sessions: SessionsService }>;
  logger?: RpcLogger;
}

export function createRunConfigFanout(options: RunConfigFanoutOptions): RunConfigFanout {
  const logger = options.logger;
  let defaults: RunConfigDefaults = {};

  const fanOut = (
    projects: ReadonlyArray<{ sessions: SessionsService }>,
    apply: (sessions: SessionsService) => void,
    message: string,
  ): void => {
    for (const project of projects) {
      try {
        apply(project.sessions);
      } catch (err) {
        logger?.error({ err }, message);
      }
    }
  };

  return {
    onRunConfigChange(next) {
      const { defaultModel } = next;
      defaults = {
        ...(defaultModel ? { defaultModel } : {}),
        ...(next.sampling !== undefined ? { sampling: next.sampling } : {}),
        ...(next.thinkingLevel !== undefined ? { thinkingLevel: next.thinkingLevel } : {}),
      };
      const projects = [...options.listProjects()];
      fanOut(
        projects,
        (sessions) => sessions.setDefaultModel(defaultModel || undefined),
        "failed to update default model for project",
      );
      fanOut(projects, (sessions) => sessions.setSampling(next.sampling), "failed to update sampling for project");
      fanOut(projects, (sessions) => sessions.setThinkingLevel(next.thinkingLevel), "failed to update thinking level for project");
    },
    defaults: () => ({ ...defaults }),
  };
}
