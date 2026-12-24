import type { SessionEvent } from "@spherse/core";

export interface SessionEventSource {
  getActiveSessionEvents(sessionId: string): readonly SessionEvent[] | null;
}

const REPLAY_BATCH_SIZE = 200;

export function detectOpenTurn(
  source: SessionEventSource,
  sessionId: string,
): boolean | null {
  const events = source.getActiveSessionEvents(sessionId);
  if (events === null) return null;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i].type === "turn/end") return false;
    if (events[i].type === "turn/start") return true;
  }
  return false;
}

export function collectOpenTurnPendingControls(
  allEvents: readonly SessionEvent[],
): SessionEvent[] {
  let turnStartIndex = -1;
  for (let i = allEvents.length - 1; i >= 0; i -= 1) {
    if (allEvents[i].type === "turn/end") return [];
    if (allEvents[i].type === "turn/start") {
      turnStartIndex = i;
      break;
    }
  }
  if (turnStartIndex < 0) return [];
  const pending = new Map<string, SessionEvent>();
  for (let i = turnStartIndex + 1; i < allEvents.length; i += 1) {
    const event = allEvents[i];
    if (event.type === "control/requested") {
      pending.set(event.data.requestId, event);
    } else if (event.type === "control/resolved") {
      pending.delete(event.data.requestId);
    }
  }
  return [...pending.values()];
}

export interface ReplayHandshakeArgs {
  source: SessionEventSource;
  sessionId: string;
  since: number | undefined;
  snapshot: readonly unknown[];
  runActive: boolean;
  notify: (event: unknown) => void;
}

export function replayHandshake(args: ReplayHandshakeArgs): boolean {
  const { source, sessionId, since, snapshot, runActive, notify } = args;
  const allEvents = source.getActiveSessionEvents(sessionId);
  if (allEvents === null) return false;
  const lastSeq = allEvents.length > 0 ? allEvents[allEvents.length - 1].seq : -1;
  notify({ type: "session_ready", lastSeq, replay: true, running: runActive });
  if (since !== undefined) {
    const events = allEvents.filter((event) => event.seq > since);
    for (let i = 0; i < events.length; i += REPLAY_BATCH_SIZE) {
      notify({ type: "replay_events", events: events.slice(i, i + REPLAY_BATCH_SIZE) });
    }
    notify({ type: "replay_done" });
  } else if (runActive) {
    for (const event of collectOpenTurnPendingControls(allEvents)) {
      notify({ type: "session_event", event });
    }
  }
  for (const event of snapshot) {
    notify(event);
  }
  return true;
}
