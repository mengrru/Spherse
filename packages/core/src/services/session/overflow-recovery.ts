import type { AgentEvent } from "@earendil-works/pi-agent-core";
import { isContextOverflow, type AssistantMessage } from "@earendil-works/pi-ai";

export const MAX_OVERFLOW_RECOVERIES = 2;

export const OVERFLOW_TARGET_TAIL_RATIOS = [0.3, 0] as const;

export interface SuppressedOverflow {
  readonly kind: "pure" | "degraded";
  readonly events: AgentEvent[];
  readonly failedSeq?: number;
}

export interface OverflowEventGateDeps {
  readonly emit: (event: AgentEvent) => void;
  readonly contextWindow: () => number | null;
  readonly canRecover: () => boolean;
  readonly lastLoggedAssistantSeq: () => number | undefined;
}

function isRecoverableOverflowMessage(
  message: AssistantMessage,
  contextWindow: number | undefined,
): boolean {
  if (!isContextOverflow(message, contextWindow)) return false;
  if (message.stopReason === "error") return true;
  if (message.stopReason === "length" && message.usage.output === 0) return true;
  return false;
}

export class OverflowEventGate {
  private readonly deps: OverflowEventGateDeps;
  private attemptCount = 0;
  private bufferedStart: AgentEvent | null = null;
  private flushedStart = false;
  private suppressed: SuppressedOverflow | null = null;
  private silentOverflowFlag = false;

  constructor(deps: OverflowEventGateDeps) {
    this.deps = deps;
  }

  get attemptIndex(): number {
    return this.attemptCount;
  }

  get silentOverflow(): boolean {
    return this.silentOverflowFlag;
  }

  handleEvent(event: AgentEvent): void {
    if (event.type === "agent_start") {
      if (this.attemptCount === 0) {
        this.deps.emit(event);
      }
      return;
    }

    if (event.type === "message_start") {
      if (event.message.role === "assistant") {
        this.bufferedStart = event;
        this.flushedStart = false;
        return;
      }
      this.deps.emit(event);
      return;
    }

    if (event.type === "message_update") {
      this.flushBufferedStart();
      this.deps.emit(event);
      return;
    }

    if (event.type === "message_end") {
      if (event.message.role !== "assistant") {
        this.deps.emit(event);
        return;
      }
      const wasFlushed = this.flushedStart;
      this.flushedStart = false;
      const assistantMsg = event.message as AssistantMessage;
      const cw = this.deps.contextWindow() ?? undefined;
      if (isContextOverflow(assistantMsg, cw) && assistantMsg.stopReason === "stop") {
        this.silentOverflowFlag = true;
        this.flushBufferedStart();
        this.deps.emit(event);
        return;
      }
      const recoverable =
        isRecoverableOverflowMessage(assistantMsg, cw) &&
        this.attemptCount < MAX_OVERFLOW_RECOVERIES &&
        this.deps.canRecover();

      if (!recoverable) {
        this.flushBufferedStart();
        this.deps.emit(event);
        return;
      }

      if (!wasFlushed) {
        const startEvent = this.bufferedStart;
        this.bufferedStart = null;
        this.suppressed = {
          kind: "pure",
          events: startEvent ? [startEvent, event] : [event],
        };
        return;
      }

      this.deps.emit(event);
      this.suppressed = {
        kind: "degraded",
        events: [],
        failedSeq: this.deps.lastLoggedAssistantSeq(),
      };
      return;
    }

    if (event.type === "turn_end") {
      if (this.suppressed !== null) {
        this.suppressed.events.push(event);
        return;
      }
      this.flushBufferedStart();
      this.deps.emit(event);
      return;
    }

    if (event.type === "agent_end") {
      if (this.suppressed !== null) {
        this.suppressed.events.push(event);
        return;
      }
      this.flushBufferedStart();
      this.deps.emit(event);
      return;
    }

    this.deps.emit(event);
  }

  consumeSuppressed(): SuppressedOverflow | null {
    const current = this.suppressed;
    this.suppressed = null;
    return current;
  }

  replay(suppressed: SuppressedOverflow): void {
    for (const evt of suppressed.events) {
      this.deps.emit(evt);
    }
  }

  advanceAttempt(): void {
    this.suppressed = null;
    this.bufferedStart = null;
    this.flushedStart = false;
    this.attemptCount += 1;
  }

  private flushBufferedStart(): void {
    if (this.bufferedStart !== null) {
      const startEvent = this.bufferedStart;
      this.bufferedStart = null;
      this.flushedStart = true;
      this.deps.emit(startEvent);
    }
  }
}
