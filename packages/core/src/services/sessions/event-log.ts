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
  private readonly onCommit: ((event: SessionEvent) => void) | undefined;
  private readonly onPersistError: ((err: Error) => void) | undefined;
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

  private nextSeq(): number {
    return this.entries.length > 0 ? this.entries[this.entries.length - 1].seq + 1 : 0;
  }

  private buildEvents(
    items: ReadonlyArray<{
      type: SessionEventType;
      data: SessionEventMap[SessionEventType];
    }>,
  ): SessionEvent[] {
    let seq = this.nextSeq();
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
    const events = this.buildEvents(items);
    this.entries.push(...events);
    this.writeChain = this.writeChain.then(async () => {
      if (this.persistError) return;
      try {
        await this.store.appendEvents(this.sessionId, events, EVENT_SCHEMA_VERSION);
      } catch (err) {
        const error = toError(err);
        this.persistError = error;
        if (this.onPersistError) {
          try {
            this.onPersistError(error);
          } catch {
            return;
          }
        }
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
    let committed: SessionEvent[] = [];
    const task = this.writeChain.then(async () => {
      if (this.persistError) throw this.persistError;
      const events = this.buildEvents(items);
      await this.store.appendEvents(this.sessionId, events, EVENT_SCHEMA_VERSION);
      this.entries.push(...events);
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
    return log;
  }
}
