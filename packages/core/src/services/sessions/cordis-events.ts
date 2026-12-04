import type { SessionsService } from "./sessions-service.js";
import type { SessionEvent } from "./events.js";
import type { SessionScope } from "../session/events.js";

export interface SessionObserver {
  event(scope: SessionScope, event: SessionEvent): void;
  closed(scope: SessionScope): void;
}

declare module "cordis" {
  interface Events {
    "session/event"(this: SessionsService, scope: SessionScope, event: SessionEvent): void;
    "session/closed"(this: SessionsService, scope: SessionScope): void;
  }
}
