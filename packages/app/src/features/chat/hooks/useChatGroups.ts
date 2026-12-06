import { useMemo } from "react";
import type { ChatEntry } from "../model/entry";
import { assembleGroups, type MessageGroup } from "../model/message-group";
import {
  computeSupersededToolCallIds,
  lastWithdrawableUserEntry,
  runningTriggerGroupId,
  shouldShowThinking,
} from "../model/group-derivations";
import { useChatSessionStore } from "../runtime/session-store";

const EMPTY_ENTRIES: ChatEntry[] = [];

interface CachedTurn {
  slice: ChatEntry[];
  group: MessageGroup;
}

const turnGroupCache = new WeakMap<ChatEntry, CachedTurn>();

function sameEntryRefs(a: ChatEntry[], b: ChatEntry[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function assembleGroupsCached(entries: ChatEntry[]): MessageGroup[] {
  if (entries.length === 0) return [];

  const slices: ChatEntry[][] = [];
  let current: ChatEntry[] | null = null;
  for (const entry of entries) {
    if (entry.kind === "user") {
      current = [entry];
      slices.push(current);
    } else if (!current) {
      current = [entry];
      slices.push(current);
    } else {
      current.push(entry);
    }
  }

  return slices.map((slice) => {
    const anchor = slice[0];
    const cached = turnGroupCache.get(anchor);
    if (cached && sameEntryRefs(cached.slice, slice)) {
      return cached.group;
    }
    const group = assembleGroups(slice)[0];
    turnGroupCache.set(anchor, { slice, group });
    return group;
  });
}

export interface ChatTimeline {
  entries: ChatEntry[];
  groups: MessageGroup[];
  supersededToolCallIds: Set<string>;
  thinking: boolean;
  runningGroupId: string | null;
  withdrawableUserId: string | null;
}

export function useChatGroups(sessionId: string): ChatTimeline {
  const entries = useChatSessionStore(
    (state) => state.sessions[sessionId]?.entries ?? EMPTY_ENTRIES,
  );
  const streaming = useChatSessionStore(
    (state) => state.sessions[sessionId]?.streaming ?? false,
  );
  return useMemo(() => {
    const groups = assembleGroupsCached(entries);
    return {
      entries,
      groups,
      supersededToolCallIds: computeSupersededToolCallIds(groups),
      thinking: shouldShowThinking(entries, streaming),
      runningGroupId: runningTriggerGroupId(groups, streaming),
      withdrawableUserId: streaming ? null : lastWithdrawableUserEntry(entries)?.id ?? null,
    };
  }, [entries, streaming]);
}
