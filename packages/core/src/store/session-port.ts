import type { SessionInfo } from "../types.js";
import type { SessionEvent } from "../services/sessions/events.js";
import type { MessageSearchHit } from "../services/sessions/search.js";

export type SessionChangeAction = "created" | "updated" | "deleted";

export interface SessionChangePayload {
  agentId: string;
  sessionId: string;
  action: SessionChangeAction;
}

export interface SessionStorePort {
  close(): Promise<void>;
  createSession(title?: string, source?: string): Promise<string>;
  getSession(id: string): Promise<SessionInfo | null>;
  listSessions(): Promise<SessionInfo[]>;
  listSessionsPage(limit: number, offset: number): Promise<{ items: SessionInfo[]; hasMore: boolean }>;
  updateSessionTitle(sessionId: string, title: string): Promise<void>;
  archiveSession(sessionId: string): Promise<void>;
  appendEvents(
    sessionId: string,
    events: ReadonlyArray<SessionEvent>,
    schemaVersion: number,
  ): Promise<void>;
  readEvents(sessionId: string): Promise<SessionEvent[]>;
  readEventsAfter(sessionId: string, sinceSeq: number, limit: number): Promise<SessionEvent[]>;
  readEventCount(sessionId: string): Promise<number>;
  maxSeq(sessionId: string): Promise<number | null>;
  searchMessages(query: string, prefetchLimit: number): Promise<MessageSearchHit[]>;
}
