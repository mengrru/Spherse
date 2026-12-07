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
  notify({ type: "session_ready", lastSeq, replay: true });
  if (since !== undefined) {
    const events = allEvents.filter((event) => event.seq > since);
    for (let i = 0; i < events.length; i += REPLAY_BATCH_SIZE) {
      notify({ type: "replay_events", events: events.slice(i, i + REPLAY_BATCH_SIZE) });
    }
    notify({ type: "replay_done" });
  }
  for (const event of snapshot) {
    notify(event);
  }
  notify({ type: "run_status", active: runActive });
  return true;
}
