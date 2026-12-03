import type { SamplingParams, ThinkingLevel } from "../../types.js";

export interface RunConfig {
  readonly defaultModel?: string;
  readonly sampling?: SamplingParams;
  readonly thinkingLevel?: ThinkingLevel;
}

export interface RunConfigSource {
  current(): RunConfig;
}

export class RunConfigHolder implements RunConfigSource {
  private config: RunConfig;

  constructor(initial?: RunConfig) {
    this.config = initial ?? {};
  }

  current(): RunConfig {
    return this.config;
  }

  update(patch: Partial<RunConfig>): void {
    this.config = { ...this.config, ...patch };
  }
}
