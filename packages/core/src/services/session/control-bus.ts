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

interface OpeningRequest {
  requestId: string;
  kind: ControlRequestKind;
  resolve: (decision: unknown) => void;
  reject: (err: Error) => void;
  emitPromise: Promise<void> | null;
  resolving: boolean;
  abortedReason?: string;
}

export type ControlEventSink = (e: SessionControlEvent) => Promise<void> | void;

export class SessionControlBus {
  private readonly opening = new Map<string, OpeningRequest>();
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
    return this.opening.size + this.pending.size;
  }

  request<T>(req: ControlRequest, timeoutMs: number, timeoutDecision: T): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const openingEntry: OpeningRequest = {
        requestId: req.requestId,
        kind: req.kind,
        resolve: resolve as (d: unknown) => void,
        reject,
        emitPromise: null,
        resolving: false,
      };
      this.opening.set(req.requestId, openingEntry);

      const promote = (): void => {
        if (openingEntry.abortedReason !== undefined) {
          this.opening.delete(req.requestId);
          void this.emitFaultTolerant(() => this.emitAborted(req.requestId, req.kind));
          return;
        }
        if (openingEntry.resolving) return;
        if (!this.opening.delete(req.requestId)) return;
        const timer = setTimeout(() => {
          if (!this.pending.delete(req.requestId)) return;
          void this.emitFaultTolerant(() =>
            this.emitResolved(req.requestId, req.kind, timeoutDecision),
          );
          (resolve as (d: unknown) => void)(timeoutDecision);
        }, timeoutMs);
        this.pending.set(req.requestId, {
          requestId: req.requestId,
          kind: req.kind,
          resolve: resolve as (d: unknown) => void,
          reject,
          timer,
        });
      };

      const fail = (error: unknown): void => {
        const wasOpening = this.opening.delete(req.requestId);
        if (openingEntry.abortedReason !== undefined) return;
        if (!wasOpening && !openingEntry.resolving) return;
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
          openingEntry.emitPromise = result;
          void result.then(promote, fail);
        } else {
          promote();
        }
      } catch (error) {
        fail(error);
      }
    });
  }

  async resolve(requestId: string, decision: unknown): Promise<void> {
    const opening = this.opening.get(requestId);
    if (opening) {
      if (opening.resolving) return;
      opening.resolving = true;
      if (opening.emitPromise) {
        try {
          await opening.emitPromise;
        } catch {
          return;
        }
      }
      if (opening.abortedReason !== undefined) return;
      if (!this.opening.delete(requestId)) return;
      try {
        await this.emitResolved(requestId, opening.kind, decision);
      } catch (error) {
        opening.reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      opening.resolve(decision);
      return;
    }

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
    const openingEntries = [...this.opening.values()];
    this.opening.clear();
    for (const entry of openingEntries) {
      entry.abortedReason = reason;
      entry.reject(new Error(reason));
    }
    const pendingEntries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of pendingEntries) {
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
