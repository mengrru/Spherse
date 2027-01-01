const DRAFT_STORAGE_PREFIX = "spherse:draft:";
let draftEpoch = 0;
const purgedAtEpoch = new Map<string, number>();

export function sessionDraftStorageKey(sessionId: string): string {
  return `${DRAFT_STORAGE_PREFIX}${sessionId}`;
}

export function getSessionDraftEpoch(): number {
  return draftEpoch;
}

export function isSessionDraftPurgedSince(sessionId: string, sinceEpoch: number): boolean {
  return (purgedAtEpoch.get(sessionId) ?? 0) > sinceEpoch;
}

export function purgeSessionDrafts(sessionIds: Iterable<string>): void {
  const epoch = ++draftEpoch;
  for (const sessionId of sessionIds) {
    if (!sessionId) continue;
    purgedAtEpoch.set(sessionId, epoch);
    if (typeof localStorage === "undefined") continue;
    try {
      localStorage.removeItem(sessionDraftStorageKey(sessionId));
    } catch {
      void 0;
    }
  }
}

export function resetPurgedSessionDraftsForTest(): void {
  draftEpoch = 0;
  purgedAtEpoch.clear();
}
