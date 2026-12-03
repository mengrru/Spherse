import type { AgentEvent } from "@earendil-works/pi-agent-core";

export interface DeltaStages {
  readonly log: (event: AgentEvent) => void;
  readonly sanitize: (event: AgentEvent) => AgentEvent;
  readonly persist: (event: AgentEvent) => void;
}

export function dispatchDelta(
  event: AgentEvent,
  stages: DeltaStages,
  sink: (event: AgentEvent) => void,
): void {
  stages.log(event);
  const next = stages.sanitize(event);
  stages.persist(next);
  sink(next);
}
