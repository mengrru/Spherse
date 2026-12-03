import type { SessionStorePort } from "../../store/session-port.js";
import { EVENT_SCHEMA_VERSION, type SessionEvent, type SessionEventMap, type SessionEventType } from "./events.js";

export interface SessionEventWriter {
  append<T extends SessionEventType>(type: T, data: SessionEventMap[T]): SessionEvent;
  readonly events: readonly SessionEvent[];
}

export interface SessionEventLogOptions {
  onCommit?: (event: SessionEvent) => void;
}

type Listener = (event: SessionEvent) => void;

function deliver(listener: (event: SessionEvent) => void, event: SessionEvent): void {
  try {
    listener(event);
  } catch {
    return;
  }
}

export class SessionEventLog implements SessionEventWriter {
  private readonly entries: SessionEvent[] = [];
  private readonly listeners = new Set<Listener>();
  private readonly onCommit: ((event: SessionEvent) => void) | undefined;

  constructor(
    private readonly store: SessionStorePort,
    private readonly sessionId: string,
    options: SessionEventLogOptions = {},
  ) {
    this.onCommit = options.onCommit;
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
    let seq = this.entries.length > 0 ? this.entries[this.entries.length - 1].seq + 1 : 0;
    const time = Date.now();
    const events = items.map(
      (item): SessionEvent =>
        ({
          type: item.type,
          seq: seq++,
          time,
          data: item.data,
        }) as SessionEvent,
    );
    this.entries.push(...events);
    try {
      this.store.appendEvents(this.sessionId, events, EVENT_SCHEMA_VERSION);
    } catch (error) {
      this.entries.splice(this.entries.length - events.length, events.length);
      throw error;
    }
    for (const event of events) {
      if (this.onCommit) deliver(this.onCommit, event);
      for (const listener of this.listeners) deliver(listener, event);
    }
    return events;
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

  static open(store: SessionStorePort, sessionId: string, options: SessionEventLogOptions = {}): SessionEventLog {
    const log = new SessionEventLog(store, sessionId, options);
    const existing = store.readEvents(sessionId);
    if (existing.some((event, index) => event.seq !== index)) {
      throw new Error(
        `Corrupt event log for session ${sessionId}: seq gap or non-contiguous sequence`,
      );
    }
    log.entries.push(...existing);
    return log;
  }
}
