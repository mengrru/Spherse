import type { ControlRequestKind, SessionControlEvent } from "../sessions/types.js";

export interface ControlRequest {
  requestId: string;
  kind: ControlRequestKind;
  toolCallId: string;
  toolName: string;
  args: unknown;
}

interface PendingRequest {
  requestId: string;
  kind: ControlRequestKind;
  resolve: (decision: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export type ControlEventSink = (e: SessionControlEvent) => Promise<void> | void;

export class SessionControlBus {
  private readonly pending = new Map<string, PendingRequest>();
  private eventSink: ControlEventSink | null = null;

  setEventSink(sink: ControlEventSink | null): void {
    this.eventSink = sink;
  }

  swapEventSink(sink: ControlEventSink | null): ControlEventSink | null {
    const previous = this.eventSink;
    this.eventSink = sink;
    return previous;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  request<T>(req: ControlRequest, timeoutMs: number, timeoutDecision: T): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(req.requestId)) return;
        void this.emitFaultTolerant(() => this.emitResolved(req.requestId, req.kind, timeoutDecision));
        (resolve as (d: unknown) => void)(timeoutDecision);
      }, timeoutMs);
      this.pending.set(req.requestId, {
        requestId: req.requestId,
        kind: req.kind,
        resolve: resolve as (d: unknown) => void,
        reject,
        timer,
      });
      const fail = (error: unknown): void => {
        clearTimeout(timer);
        if (!this.pending.delete(req.requestId)) return;
        reject(error instanceof Error ? error : new Error(String(error)));
      };
      try {
        const result = this.emit({
          type: "control_request",
          requestId: req.requestId,
          kind: req.kind,
          toolCallId: req.toolCallId,
          toolName: req.toolName,
          args: req.args,
        });
        if (result && typeof result.then === "function") {
          void result.then(undefined, fail);
        }
      } catch (error) {
        fail(error);
      }
    });
  }

  async resolve(requestId: string, decision: unknown): Promise<void> {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(requestId);
    try {
      await this.emitResolved(requestId, entry.kind, decision);
    } catch (error) {
      entry.reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    entry.resolve(decision);
  }

  rejectAll(reason: string): void {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      void this.emitFaultTolerant(() => this.emitAborted(entry.requestId, entry.kind));
    }
  }

  private async emitFaultTolerant(emit: () => Promise<void> | void): Promise<void> {
    try {
      await emit();
    } catch {
      return;
    }
  }

  private emit(e: SessionControlEvent): Promise<void> | void {
    return this.eventSink?.(e);
  }

  private emitResolved(requestId: string, kind: ControlRequestKind, decision: unknown): Promise<void> | void {
    if (kind === "approval") {
      const d = decision as { approved: boolean; reason?: string };
      return this.emit({
        type: "control_resolved",
        requestId,
        kind,
        approved: d.approved,
        reason: d.reason,
      });
    }
    if (kind === "question") {
      const d = decision as { answer?: string; timedOut: boolean };
      return this.emit({
        type: "control_resolved",
        requestId,
        kind,
        answer: d.answer,
        timedOut: d.timedOut,
      });
    }
    return undefined;
  }

  private emitAborted(requestId: string, kind: ControlRequestKind): Promise<void> | void {
    if (kind === "approval") {
      return this.emit({
        type: "control_resolved",
        requestId,
        kind,
        approved: false,
        aborted: true,
      });
    }
    return this.emit({
      type: "control_resolved",
      requestId,
      kind,
      timedOut: false,
      aborted: true,
    });
  }
}
