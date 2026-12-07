import type { Agent, AgentEvent } from "@earendil-works/pi-agent-core";
import type { Context } from "../../cordis.js";
import type { Logger } from "../../logger.js";
import { logAgentEvent } from "../../bridge/agent-events.js";
import { dispatchDelta, type DeltaStages } from "../../bridge/delta-pipeline.js";
import type { SessionEventLog } from "../sessions/event-log.js";
import type { SessionControlEvent } from "../sessions/types.js";
import type { AttachmentSanitizer } from "./attachments/sanitizer.js";
import type { ControlEventSink } from "./control-bus.js";

export type RunnerEventHandler = (event: AgentEvent | SessionControlEvent) => void;

export function subscribeAgentEvents(agent: Agent, dispatch: (event: AgentEvent) => void): () => void {
  return agent.subscribe((event) => {
    if (
      (event.type === "message_start" || event.type === "message_update" || event.type === "message_end") &&
      (event.message as { role?: string } | undefined)?.role === "system"
    ) {
      return;
    }
    if (event.type === "agent_end" && event.messages.some((m) => m.role === "system")) {
      dispatch({ ...event, messages: event.messages.filter((m) => m.role !== "system") });
      return;
    }
    dispatch(event);
  });
}

export function createAgentDispatch(
  agent: Agent,
  stages: {
    readonly eventLogger: Logger;
    readonly eventLog: SessionEventLog;
    readonly sanitizer: AttachmentSanitizer | null;
    readonly onEvent: RunnerEventHandler;
  },
): () => void {
  const pipeline: DeltaStages = {
    log: (event) => logAgentEvent(stages.eventLogger, event),
    sanitize: stages.sanitizer ? stages.sanitizer.transform : (event) => event,
    persist: (event) => persistAgentEvent(stages.eventLog, event),
  };
  return subscribeAgentEvents(agent, (event) => dispatchDelta(event, pipeline, stages.onEvent));
}

export function persistingControlSink(
  eventLog: SessionEventLog,
  onEvent: RunnerEventHandler,
  log: Context["logger"],
): ControlEventSink {
  const notify = (event: AgentEvent | SessionControlEvent): void => {
    try {
      onEvent(event);
    } catch (err) {
      log.warn(err, "control event notification failed after commit: %s", event.type);
    }
  };
  return (event) => {
    if (event.type !== "control_request" && event.type !== "control_resolved") {
      notify(event);
      return;
    }
    if (event.type === "control_request") {
      return eventLog
        .appendAndFlush("control/requested", {
          requestId: event.requestId,
          kind: event.kind,
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: event.args,
        })
        .then((persisted) => {
          notify({ ...event, seq: persisted.seq });
        });
    }
    const payload = {
      requestId: event.requestId,
      kind: event.kind,
      ...(event.kind === "approval"
        ? { approved: event.approved, ...(event.reason !== undefined ? { reason: event.reason } : {}) }
        : {}),
      ...(event.kind === "question"
        ? { ...(event.answer !== undefined ? { answer: event.answer } : {}), timedOut: event.timedOut }
        : {}),
      ...(event.aborted !== undefined ? { aborted: event.aborted } : {}),
    };
    if (event.aborted === true) {
      const persisted = eventLog.append("control/resolved", payload);
      notify({ ...event, seq: persisted.seq });
      return;
    }
    return eventLog.appendAndFlush("control/resolved", payload).then((persisted) => {
      notify({ ...event, seq: persisted.seq });
    });
  };
}

export function persistAgentEvent(eventLog: SessionEventLog, event: AgentEvent): void {
  if (event.type === "message_end") {
    appendMessageEvent(eventLog, event.message);
  } else if (event.type === "agent_end") {
    const lastMessage = [...event.messages]
      .reverse()
      .find((message) => message.role === "assistant") as { stopReason?: string } | undefined;
    eventLog.append("turn/end", {
      reason:
        lastMessage?.stopReason === "error"
          ? "error"
          : lastMessage?.stopReason === "aborted"
            ? "aborted"
            : "completed",
    });
  }
}

function appendMessageEvent(eventLog: SessionEventLog, message: unknown): void {
  const role = (message as { role?: string }).role;
  if (role === "assistant") {
    eventLog.append("assistant/message", { message: message as never });
  } else if (role === "toolResult") {
    eventLog.append("tool/result", { message: message as never });
  }
}
