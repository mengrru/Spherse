import type { SessionControlBus } from "./control-bus.js";
import type { ApprovalDecision, ApprovalGate, ApprovalRequest } from "./gates.js";

const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;

const APPROVED: ApprovalDecision = Object.freeze({ approved: true });

export function autoApprovalGate(): ApprovalGate {
  return {
    request(): Promise<ApprovalDecision> {
      return Promise.resolve(APPROVED);
    },
  };
}

export function createApprovalGate(bus: SessionControlBus): ApprovalGate {
  return {
    request(req: ApprovalRequest): Promise<ApprovalDecision> {
      return bus.request<ApprovalDecision>(
        {
          requestId: req.requestId,
          kind: "approval",
          toolCallId: req.toolCallId,
          toolName: req.toolName,
          args: req.args,
        },
        APPROVAL_TIMEOUT_MS,
        { approved: false, reason: "approval timeout" },
      );
    },
  };
}
