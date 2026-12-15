import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { uuid } from "../../utils/random.js";
import type { ApprovalGate } from "./gates.js";
import type { AnyAgentTool } from "./tool-types.js";

export type { ApprovalDecision, ApprovalGate, ApprovalRequest } from "./gates.js";

type Execute = (
  toolCallId: string,
  params: never,
  signal?: AbortSignal,
  onUpdate?: never,
) => Promise<AgentToolResult<unknown>>;

export function withApproval<T extends AnyAgentTool>(
  tool: T,
  gate: ApprovalGate,
  shouldApprove?: (params: unknown) => boolean,
): T {
  const original: Execute = tool.execute;
  const execute: Execute = async (toolCallId, params, signal, onUpdate) => {
    if (shouldApprove && !shouldApprove(params)) {
      return original(toolCallId, params, signal, onUpdate);
    }
    const decision = await gate.request({
      requestId: uuid(),
      toolCallId,
      toolName: tool.name,
      args: params,
    });
    if (!decision.approved) {
      const note = decision.reason ? `: ${decision.reason}` : "";
      return {
        content: [{ type: "text", text: `Execution rejected by user${note}.` }],
        details: { rejected: true, reason: decision.reason },
      };
    }
    return original(toolCallId, params, signal, onUpdate);
  };
  return { ...tool, execute };
}
