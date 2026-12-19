import {
  Agent,
  type AfterToolCallResult,
  type AgentMessage,
  type StreamFn,
} from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import { cleanupSessionResources } from "@earendil-works/pi-ai/session-resources";
import type { Logger } from "../logger.js";
import type { AgentProfile } from "../types.js";
import type { ModelsService } from "../services/models/models-service.js";
import type { RunConfigSource } from "../services/sessions/run-config.js";
import type { ContextProjector, ToolCallView, ToolResultView, ToolVeto } from "../services/session/events.js";
import type { AnyAgentTool } from "../services/session/tool-types.js";
import { createModelResolver } from "../services/session/model-resolver.js";

export interface ToolHooks {
  beforeToolCall(call: ToolCallView): Promise<ToolVeto | undefined>;
  guardToolResult?(result: ToolResultView): Promise<AfterToolCallResult | undefined>;
  afterToolCall(result: ToolResultView): void;
}

export function wireToolHooks(agent: Agent, hooks: ToolHooks, logger: Logger): void {
  agent.beforeToolCall = async (context) => {
    const veto = await hooks.beforeToolCall({
      toolCallId: context.toolCall.id,
      toolName: context.toolCall.name,
      args: context.args,
    });
    return veto ? { block: true, reason: veto.reason } : undefined;
  };
  agent.afterToolCall = async (context) => {
    let override: AfterToolCallResult | undefined;
    if (hooks.guardToolResult) {
      try {
        override = await hooks.guardToolResult({
          toolCallId: context.toolCall.id,
          toolName: context.toolCall.name,
          args: context.args,
          result: context.result,
          isError: context.isError,
        });
      } catch (err) {
        logger.error({ err }, "tool output guard failed; tool result kept");
      }
    }
    const effectiveResult = override
      ? {
          ...context.result,
          ...(override.content !== undefined ? { content: override.content } : {}),
          ...(override.details !== undefined ? { details: override.details } : {}),
        }
      : context.result;
    const effectiveIsError = override?.isError ?? context.isError;
    try {
      hooks.afterToolCall({
        toolCallId: context.toolCall.id,
        toolName: context.toolCall.name,
        args: context.args,
        result: effectiveResult,
        isError: effectiveIsError,
      });
    } catch (err) {
      logger.error({ err }, "agent/tool/after observer failed; tool result kept");
    }
    return override;
  };
}

export interface AgentInput {
  readonly profile: AgentProfile;
  readonly sessionId: string;
  readonly systemPrompt: string;
  readonly tools: readonly AnyAgentTool[];
  readonly contextProjectors: readonly ContextProjector[];
  readonly streamFn: StreamFn;
  readonly models: ModelsService;
  readonly runConfig: RunConfigSource;
  readonly logger: Logger;
}

export async function constructAgent(input: AgentInput): Promise<Agent> {
  const { profile, sessionId, systemPrompt, tools, contextProjectors, streamFn, models, runConfig, logger } = input;
  const model = createModelResolver(models).resolveFor(profile, runConfig.current().defaultModel);
  if (!model) {
    logger.warn("model not resolvable, agent will wait for model config: %s", profile.id);
  }
  return new Agent({
    initialState: {
      systemPrompt,
      model,
      thinkingLevel: profile.thinkingLevel ?? runConfig.current().thinkingLevel ?? "medium",
      tools: [...tools],
    },
    sessionId,
    streamFn,
    identity: { attribution: null },
    convertToLlm(messages) {
      let projected: AgentMessage[] = messages;
      for (const projector of contextProjectors) {
        projected = projector(projected);
      }
      return projected.filter(
        (m) => m.role === "system" || m.role === "user" || m.role === "assistant" || m.role === "toolResult",
      ) as Message[];
    },
  });
}

export function releaseSessionResources(sessionId: string, log?: { warn(message: string, ...args: unknown[]): void }): void {
  try {
    cleanupSessionResources(sessionId);
  } catch (err) {
    log?.warn("failed to cleanup pi-ai session resources: session=%s %o", sessionId, err);
  }
}
