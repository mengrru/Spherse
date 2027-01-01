const DRAFT_STORAGE_PREFIX = "spherse:draft:";
const purgedSessionIds = new Set<string>();

export function sessionDraftStorageKey(sessionId: string): string {
  return `${DRAFT_STORAGE_PREFIX}${sessionId}`;
}

export function isSessionDraftPurged(sessionId: string): boolean {
  return purgedSessionIds.has(sessionId);
}

export function purgeSessionDrafts(sessionIds: Iterable<string>): void {
  for (const sessionId of sessionIds) {
    if (!sessionId) continue;
    purgedSessionIds.add(sessionId);
    if (typeof localStorage === "undefined") continue;
    try {
      localStorage.removeItem(sessionDraftStorageKey(sessionId));
    } catch {
      void 0;
    }
  }
}

export function resetPurgedSessionDraftsForTest(): void {
  purgedSessionIds.clear();
}
