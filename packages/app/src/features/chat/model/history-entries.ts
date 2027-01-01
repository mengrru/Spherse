import type { SessionMessagesPageResponse } from "@spherse/contracts";
import {
  isAssistantMessage,
  isToolResultMessage,
  isUserMessage,
} from "./agent-event-parse";
import {
  findOptimisticUserIndex,
  type ChatEntry,
  type EntryId,
} from "./entry";
import {
  projectAssistantEntry,
  projectToolResultEntry,
  projectUserEntry,
} from "./entry-reducer";
import type { ChatEntryState } from "./entry-state";

export type HistoryPageEntry = SessionMessagesPageResponse["entries"][number];
export type HistoryPageMode = "latest" | "loadMore";

export function parseHistoryEntries(pageEntries: HistoryPageEntry[]): ChatEntry[] {
  const parsed: ChatEntry[] = [];
  for (const entry of pageEntries) {
    const { id, message } = entry;
    if (isUserMessage(message)) {
      parsed.push(
        projectUserEntry(id, message, {
          ...(entry.source === "triggered" ? { source: entry.source } : {}),
          ...(entry.triggerName !== undefined ? { triggerName: entry.triggerName } : {}),
        }),
      );
      continue;
    }
    if (isAssistantMessage(message)) {
      parsed.push(projectAssistantEntry(id, message));
      continue;
    }
    if (isToolResultMessage(message)) {
      parsed.push(projectToolResultEntry(id, message));
    }
  }
  return pairToolResultOwners(parsed);
}

export function applyHistoryPage<T extends ChatEntryState>(
  state: T,
  page: SessionMessagesPageResponse,
  mode: HistoryPageMode,
): T {
  const parsed = parseHistoryEntries(page.entries);

  let local = state.entries;
  if (mode === "latest") {
    local = local.filter((entry) => {
      if (entry.seq !== undefined) return true;
      if (entry.kind === "user") return true;
      if (entry.kind === "error") return true;
      return false;
    });
  }

  const existingBySeq = new Map<number, ChatEntry>();
  for (const entry of local) {
    if (entry.seq !== undefined) existingBySeq.set(entry.seq, entry);
  }
  const mergedBySeq = new Map<number, ChatEntry>(existingBySeq);
  for (const entry of parsed) {
    if (entry.seq === undefined) continue;
    const existing = existingBySeq.get(entry.seq);
    mergedBySeq.set(entry.seq, existing ? { ...entry, id: existing.id } : entry);
  }
  const seqEntries = [...mergedBySeq.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, entry]) => entry);
  const tail = local.filter((entry) => entry.seq === undefined);
  let entries = [...seqEntries, ...tail];

  let cursor = state.cursor;
  if (mode === "latest") {
    for (const pageEntry of parsed) {
      if (pageEntry.kind !== "user" || pageEntry.triggered) continue;
      const optimisticIndex = findOptimisticUserIndex(entries, {
        text: pageEntry.text,
        ...(pageEntry.attachments
          ? { attachmentPaths: pageEntry.attachments.map((item) => item.path) }
          : {}),
      });
      if (optimisticIndex >= 0) {
        entries = entries.filter((_, index) => index !== optimisticIndex);
      }
    }
    for (const entry of parsed) {
      if (entry.seq !== undefined && entry.seq > cursor) cursor = entry.seq;
    }
  }

  const ids = new Set(entries.map((entry) => entry.id));
  return {
    ...state,
    entries,
    cursor,
    openStreamId: pickIfPresent(state.openStreamId, ids),
    ownerAssistantId: pickIfPresent(state.ownerAssistantId, ids),
  } as T;
}

function pairToolResultOwners(entries: ChatEntry[]): ChatEntry[] {
  const ownerByToolCall = new Map<string, EntryId>();
  for (const entry of entries) {
    if (entry.kind !== "assistant") continue;
    for (const toolCall of entry.toolCalls) {
      ownerByToolCall.set(toolCall.toolCallId, entry.id);
    }
  }
  if (ownerByToolCall.size === 0) return entries;
  return entries.map((entry) => {
    if (entry.kind !== "tool-result") return entry;
    const ownerId = ownerByToolCall.get(entry.toolCallId);
    return ownerId !== undefined ? { ...entry, ownerId } : entry;
  });
}

function pickIfPresent(id: EntryId | null, ids: Set<EntryId>): EntryId | null {
  return id !== null && ids.has(id) ? id : null;
}
