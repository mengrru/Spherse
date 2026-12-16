import { ConflictError } from "../../errors.js";
import type { SessionStorePort } from "../../store/session-port.js";
import { EVENT_SCHEMA_VERSION, type SessionEvent, type SessionEventMap, type SessionEventType } from "./events.js";

export interface SessionEventWriter {
  append<T extends SessionEventType>(type: T, data: SessionEventMap[T]): SessionEvent;
  appendAndFlush<T extends SessionEventType>(type: T, data: SessionEventMap[T]): Promise<SessionEvent>;
  readonly events: readonly SessionEvent[];
}

export interface SessionEventLogOptions {
  onCommit?: (event: SessionEvent) => void;
  onPersistError?: (err: Error) => void;
}

type Listener = (event: SessionEvent) => void;

interface PendingTransactionalOp {
  startSeq: number;
  count: number;
  streamedAfter: boolean;
}

function deliver(listener: (event: SessionEvent) => void, event: SessionEvent): void {
  try {
    listener(event);
  } catch {
    return;
  }
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

export class SessionEventLog implements SessionEventWriter {
  private readonly entries: SessionEvent[] = [];
  private readonly listeners = new Set<Listener>();
  private readonly pendingTransactionalOps: PendingTransactionalOp[] = [];
  private readonly onCommit: ((event: SessionEvent) => void) | undefined;
  private readonly onPersistError: ((err: Error) => void) | undefined;
  private seqCursor = 0;
  private writeChain: Promise<void> = Promise.resolve();
  private persistError: Error | null = null;

  constructor(
    private readonly store: SessionStorePort,
    private readonly sessionId: string,
    options: SessionEventLogOptions = {},
  ) {
    this.onCommit = options.onCommit;
    this.onPersistError = options.onPersistError;
  }

  get hasWriteError(): boolean {
    return this.persistError !== null;
  }

  get writeError(): Error | null {
    return this.persistError;
  }

  private buildEventsFrom(
    startSeq: number,
    items: ReadonlyArray<{
      type: SessionEventType;
      data: SessionEventMap[SessionEventType];
    }>,
  ): SessionEvent[] {
    let seq = startSeq;
    const time = Date.now();
    return items.map(
      (item): SessionEvent =>
        ({
          type: item.type,
          seq: seq++,
          time,
          data: item.data,
        }) as SessionEvent,
    );
  }

  private insertOrdered(events: ReadonlyArray<SessionEvent>): void {
    if (events.length === 0) return;
    const firstSeq = events[0].seq;
    const idx = this.entries.findIndex((entry) => entry.seq > firstSeq);
    if (idx === -1) {
      this.entries.push(...events);
    } else {
      this.entries.splice(idx, 0, ...events);
    }
  }

  private failPersist(err: unknown): Error {
    const error = toError(err);
    if (!this.persistError) {
      this.persistError = error;
      if (this.onPersistError) {
        try {
          this.onPersistError(error);
        } catch {
          return error;
        }
      }
    }
    return error;
  }

  private rollbackPendingOp(op: PendingTransactionalOp, opIndex: number): void {
    if (op.streamedAfter) return;
    this.seqCursor -= op.count;
    for (let i = opIndex; i < this.pendingTransactionalOps.length; i += 1) {
      this.pendingTransactionalOps[i].startSeq -= op.count;
    }
  }

  private notifyAll(events: ReadonlyArray<SessionEvent>): void {
    for (const event of events) {
      if (this.onCommit) deliver(this.onCommit, event);
      for (const listener of this.listeners) deliver(listener, event);
    }
  }

  append<T extends SessionEventType>(type: T, data: SessionEventMap[T]): SessionEvent {
    return this.appendBatch([{ type, data }])[0];
  }

  appendBatch(
    items: ReadonlyArray<{
      type: SessionEventType;
      data: SessionEventMap[SessionEventType];
    }>,
  ): SessionEvent[] {
    if (items.length === 0) return [];
    if (this.persistError) throw this.persistError;
    for (const pending of this.pendingTransactionalOps) {
      pending.streamedAfter = true;
    }
    const startSeq = this.seqCursor;
    this.seqCursor += items.length;
    const events = this.buildEventsFrom(startSeq, items);
    this.entries.push(...events);
    this.writeChain = this.writeChain.then(async () => {
      if (this.persistError) return;
      try {
        await this.store.appendEvents(this.sessionId, events, EVENT_SCHEMA_VERSION);
      } catch (err) {
        this.failPersist(err);
      }
    });
    this.notifyAll(events);
    return events;
  }

  async appendAndFlush<T extends SessionEventType>(
    type: T,
    data: SessionEventMap[T],
  ): Promise<SessionEvent> {
    const [event] = await this.appendBatchAndFlush([{ type, data }]);
    return event;
  }

  async appendBatchAndFlush(
    items: ReadonlyArray<{
      type: SessionEventType;
      data: SessionEventMap[SessionEventType];
    }>,
  ): Promise<SessionEvent[]> {
    if (items.length === 0) return [];
    if (this.persistError) throw this.persistError;
    const op: PendingTransactionalOp = {
      startSeq: this.seqCursor,
      count: items.length,
      streamedAfter: false,
    };
    this.seqCursor += items.length;
    this.pendingTransactionalOps.push(op);

    const removeOp = (): number => {
      const idx = this.pendingTransactionalOps.indexOf(op);
      if (idx !== -1) this.pendingTransactionalOps.splice(idx, 1);
      return idx;
    };

    let committed: SessionEvent[] = [];
    const task = this.writeChain.then(async () => {
      if (this.persistError) {
        const opIndex = removeOp();
        this.rollbackPendingOp(op, opIndex);
        throw this.persistError;
      }
      const events = this.buildEventsFrom(op.startSeq, items);
      try {
        await this.store.appendEvents(this.sessionId, events, EVENT_SCHEMA_VERSION);
      } catch (err) {
        const opIndex = removeOp();
        if (op.streamedAfter || err instanceof ConflictError) {
          this.failPersist(err);
        } else {
          this.rollbackPendingOp(op, opIndex);
        }
        throw err;
      }
      removeOp();
      this.insertOrdered(events);
      this.notifyAll(events);
      committed = events;
    });
    this.writeChain = task.catch(() => undefined);
    await task;
    return committed;
  }

  async flush(): Promise<void> {
    await this.writeChain;
    if (this.persistError) throw this.persistError;
  }

  get events(): readonly SessionEvent[] {
    return this.entries;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  static async open(
    store: SessionStorePort,
    sessionId: string,
    options: SessionEventLogOptions = {},
  ): Promise<SessionEventLog> {
    const log = new SessionEventLog(store, sessionId, options);
    const existing = await store.readEvents(sessionId);
    if (existing.some((event, index) => event.seq !== index)) {
      throw new Error(
        `Corrupt event log for session ${sessionId}: seq gap or non-contiguous sequence`,
      );
    }
    log.entries.push(...existing);
    log.seqCursor = existing.length;
    return log;
  }
}
