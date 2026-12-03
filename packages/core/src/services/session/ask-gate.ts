import type { SessionControlBus } from "./control-bus.js";
import type { AskGate, AskOutcome } from "./gates.js";

export function createAskGate(bus: SessionControlBus): AskGate {
  return {
    ask(req, timeoutMs): Promise<AskOutcome> {
      return bus.request<AskOutcome>(
        {
          requestId: req.requestId,
          kind: "question",
          toolCallId: req.toolCallId,
          toolName: req.toolName,
          args: req.args,
        },
        timeoutMs,
        { timedOut: true },
      );
    },
  };
}
