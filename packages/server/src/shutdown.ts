import type { FastifyInstance } from "fastify";
import { settleWithin, type Logger } from "@spherse/core";
import type { ChatSessionHub } from "@spherse/rpc/chat";
import type { ProjectRegistry } from "./registry.js";

export const DEFAULT_SERVER_CLOSE_STAGE_TIMEOUT_MS = 10_000;

export type ServerCloseOutcome = "timeout" | "error";

export interface ServerCloseOptions {
  stageTimeoutMs?: number;
  onStageOutcome?: (
    stage: ServerCloseStage,
    outcome: ServerCloseOutcome,
    detail: unknown,
  ) => void;
}

export interface ServerCloseDeps {
  hub: ChatSessionHub;
  registry: ProjectRegistry;
  fastify: FastifyInstance;
  logger: Logger;
  host: { dispose(): Promise<void> };
  previewTickets?: { clear(): void };
}

export interface ServerStartupRollbackDeps {
  fastify: FastifyInstance;
  chatHub: ChatSessionHub;
  agentHost: { dispose(): Promise<void> } | undefined;
  logger: Logger;
}

const STAGE_RUNNERS = {
  "registry.removeAll": (deps: ServerCloseDeps) => deps.registry.removeAll(),
  "fastify.close": (deps: ServerCloseDeps) => deps.fastify.close(),
  "host.dispose": (deps: ServerCloseDeps) => deps.host.dispose(),
} satisfies Record<string, (deps: ServerCloseDeps) => Promise<void>>;

export type ServerCloseStage = keyof typeof STAGE_RUNNERS;

export function serverCloseBudgetMs(
  stageTimeoutMs: number = DEFAULT_SERVER_CLOSE_STAGE_TIMEOUT_MS,
): number {
  return Object.keys(STAGE_RUNNERS).length * stageTimeoutMs;
}

export async function rollbackServerStartup(deps: ServerStartupRollbackDeps): Promise<void> {
  const steps: ReadonlyArray<readonly [string, () => Promise<void> | void]> = [
    ["host.dispose", () => deps.agentHost?.dispose()],
    ["chatHub.close", () => deps.chatHub.close()],
    ["fastify.close", () => deps.fastify.close()],
  ];
  for (const [step, run] of steps) {
    try {
      await run();
    } catch (err) {
      deps.logger.error({ err, step }, "server startup rollback step failed");
    }
  }
}

export async function closeMultiProjectServer(
  deps: ServerCloseDeps,
  options?: ServerCloseOptions,
): Promise<void> {
  const stageTimeoutMs = options?.stageTimeoutMs ?? DEFAULT_SERVER_CLOSE_STAGE_TIMEOUT_MS;
  const onStageOutcome =
    options?.onStageOutcome ??
    ((stage: ServerCloseStage, outcome: ServerCloseOutcome, detail: unknown) => {
      deps.logger.warn(
        { stage, outcome, err: outcome === "error" ? detail : undefined },
        "server close stage did not complete",
      );
    });

  try {
    deps.previewTickets?.clear();
  } catch (err) {
    deps.logger.error({ err }, "preview tickets clear failed");
  }

  try {
    deps.hub.close();
  } catch (err) {
    deps.logger.error({ err }, "chat hub close failed");
  }

  for (const stage of Object.keys(STAGE_RUNNERS) as ServerCloseStage[]) {
    await settleWithin(STAGE_RUNNERS[stage](deps), stageTimeoutMs, (outcome, detail) => {
      onStageOutcome(stage, outcome, detail);
    });
  }
}
