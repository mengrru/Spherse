import type { SessionsService } from "./sessions-service.js";
import type { SessionEvent } from "./events.js";

export interface SessionScope {
  readonly agentId: string;
  readonly sessionId: string;
}

export interface SessionObserver {
  readonly scope: SessionScope;
  event(event: SessionEvent): void;
  closed(): void;
}

declare module "cordis" {
  interface Events {
    "session/event"(this: SessionsService, scope: SessionScope, event: SessionEvent): void;
    "session/closed"(this: SessionsService, scope: SessionScope): void;
  }
}
