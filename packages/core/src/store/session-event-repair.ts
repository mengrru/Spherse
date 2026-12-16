import type { SessionEvent } from "../services/sessions/events.js";

export interface SessionEventRepairStats {
  readonly originalCount: number;
  readonly repairedCount: number;
  readonly droppedDuplicates: number;
  readonly droppedRedundantTurnEnds: number;
  readonly resequenced: number;
}

export interface SessionEventReconcileResult {
  readonly events: SessionEvent[];
  readonly repaired: boolean;
  readonly stats: SessionEventRepairStats;
}

interface KeptEntry {
  readonly origSeq: number;
  readonly event: SessionEvent;
  readonly dataKey: string;
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const prop = record[key];
      if (prop === undefined) continue;
      sorted[key] = canonicalizeValue(prop);
    }
    return sorted;
  }
  return value;
}

function canonicalDataKey(data: unknown): string {
  return JSON.stringify(canonicalizeValue(data)) ?? "null";
}

function isTurnOpen(kept: readonly KeptEntry[]): boolean {
  for (let i = kept.length - 1; i >= 0; i -= 1) {
    const type = kept[i].event.type;
    if (type === "turn/end") return false;
    if (type === "turn/start") return true;
  }
  return false;
}

const POST_TURN_BOUNDARY_TYPES: ReadonlySet<SessionEvent["type"]> = new Set([
  "turn/start",
  "turn/end",
  "user/message",
  "turn/withdrawn",
  "turn/retried",
  "compaction/applied",
]);

function hasPostTurnBoundaryAfter(kept: readonly KeptEntry[], index: number): boolean {
  for (let i = index + 1; i < kept.length; i += 1) {
    if (POST_TURN_BOUNDARY_TYPES.has(kept[i].event.type)) return true;
  }
  return false;
}

function findLastOrigSeqIndex(kept: readonly KeptEntry[], origSeq: number): number {
  for (let i = kept.length - 1; i >= 0; i -= 1) {
    if (kept[i].origSeq === origSeq) return i;
  }
  return -1;
}

function hasExactDuplicate(
  kept: readonly KeptEntry[],
  origSeq: number,
  type: SessionEvent["type"],
  dataKey: string,
): boolean {
  for (let i = kept.length - 1; i >= 0; i -= 1) {
    const entry = kept[i];
    if (entry.origSeq === origSeq && entry.event.type === type && entry.dataKey === dataKey) {
      return true;
    }
  }
  return false;
}

function remapSeqList(
  seqs: readonly number[],
  newSeq: number,
  origToNew: ReadonlyMap<number, readonly number[]>,
): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const seq of seqs) {
    const mapped = origToNew.get(seq);
    if (mapped && mapped.length > 0) {
      for (const target of mapped) {
        if (target < newSeq && !seen.has(target)) {
          seen.add(target);
          out.push(target);
        }
      }
    } else if (seq < newSeq && !seen.has(seq)) {
      seen.add(seq);
      out.push(seq);
    }
  }
  return out;
}

function remapControlEventRefs(
  event: SessionEvent,
  newSeq: number,
  origToNew: ReadonlyMap<number, readonly number[]>,
): SessionEvent {
  if (event.type === "turn/retried") {
    const raw = Array.isArray(event.data?.abandonedSeqs) ? event.data.abandonedSeqs : [];
    const abandonedSeqs = remapSeqList(raw, newSeq, origToNew);
    return {
      ...event,
      seq: newSeq,
      data: { ...event.data, abandonedSeqs },
    };
  }
  if (event.type === "compaction/applied") {
    const rawExcluded = Array.isArray(event.data?.excludedSeqs) ? event.data.excludedSeqs : [];
    const excludedSeqs = remapSeqList(rawExcluded, newSeq, origToNew);
    const anchorTargets = origToNew.get(event.data.anchorSeq);
    const anchorSeq =
      anchorTargets && anchorTargets.length > 0
        ? anchorTargets[anchorTargets.length - 1]
        : newSeq > 0
          ? Math.min(event.data.anchorSeq, newSeq - 1)
          : event.data.anchorSeq;
    return {
      ...event,
      seq: newSeq,
      data: { ...event.data, anchorSeq, excludedSeqs },
    };
  }
  if (event.type === "turn/withdrawn") {
    const targets = origToNew.get(event.data.seq);
    const seq =
      targets && targets.length > 0
        ? targets[0]
        : newSeq > 0
          ? Math.min(event.data.seq, newSeq - 1)
          : event.data.seq;
    return {
      ...event,
      seq: newSeq,
      data: { ...event.data, seq },
    };
  }
  return event.seq === newSeq ? event : ({ ...event, seq: newSeq } as SessionEvent);
}

export function hasNonMonotonicSeq(events: readonly SessionEvent[], initialPrevSeq = -1): boolean {
  let prev = initialPrevSeq;
  for (const event of events) {
    if (event.seq <= prev) return true;
    prev = event.seq;
  }
  return false;
}

export function reconcileSessionEventSequence(
  events: readonly SessionEvent[],
  sessionId: string,
): SessionEventReconcileResult {
  let needsRepair = false;
  for (let i = 0; i < events.length; i += 1) {
    if (events[i].seq !== i) {
      needsRepair = true;
      break;
    }
  }
  if (!needsRepair) {
    return {
      events: [...events],
      repaired: false,
      stats: {
        originalCount: events.length,
        repairedCount: events.length,
        droppedDuplicates: 0,
        droppedRedundantTurnEnds: 0,
        resequenced: 0,
      },
    };
  }

  const kept: KeptEntry[] = [];
  let highestSeenSeq = -1;
  let droppedDuplicates = 0;
  let droppedRedundantTurnEnds = 0;

  for (const event of events) {
    if (event.seq > highestSeenSeq + 1) {
      throw new Error(
        `Corrupt event log for session ${sessionId}: expected seq ${highestSeenSeq + 1} got ${event.seq}`,
      );
    }
    const dataKey = canonicalDataKey(event.data);
    if (event.seq === highestSeenSeq + 1) {
      highestSeenSeq = event.seq;
      kept.push({ origSeq: event.seq, event, dataKey });
      continue;
    }

    if (hasExactDuplicate(kept, event.seq, event.type, dataKey)) {
      droppedDuplicates += 1;
      continue;
    }

    const existingIdx = findLastOrigSeqIndex(kept, event.seq);

    if (event.type === "turn/end") {
      if (existingIdx !== -1 && kept[existingIdx].event.type === "turn/end") {
        const existingReason = kept[existingIdx].event.data.reason;
        if (existingReason === "aborted" && event.data.reason !== "aborted") {
          if (existingIdx === kept.length - 1 || hasPostTurnBoundaryAfter(kept, existingIdx)) {
            kept[existingIdx] = { origSeq: event.seq, event, dataKey };
          } else {
            kept.splice(existingIdx, 1);
            kept.push({ origSeq: event.seq, event, dataKey });
          }
        }
        droppedRedundantTurnEnds += 1;
        continue;
      }
      if (!isTurnOpen(kept)) {
        droppedRedundantTurnEnds += 1;
        continue;
      }
      kept.push({ origSeq: event.seq, event, dataKey });
      continue;
    }

    if (
      existingIdx !== -1 &&
      kept[existingIdx].event.type === "turn/end" &&
      kept[existingIdx].event.data.reason === "aborted"
    ) {
      if (hasPostTurnBoundaryAfter(kept, existingIdx)) {
        kept.splice(existingIdx, 0, { origSeq: event.seq, event, dataKey });
      } else {
        kept.splice(existingIdx, 1);
        kept.push({ origSeq: event.seq, event, dataKey });
        droppedRedundantTurnEnds += 1;
      }
      continue;
    }

    kept.push({ origSeq: event.seq, event, dataKey });
  }

  const origToNew = new Map<number, number[]>();
  const result: SessionEvent[] = [];
  let resequenced = 0;

  for (let newSeq = 0; newSeq < kept.length; newSeq += 1) {
    const { origSeq, event } = kept[newSeq];
    if (newSeq !== origSeq) {
      resequenced += 1;
    }
    const remapped = remapControlEventRefs(event, newSeq, origToNew);
    result.push(remapped);
    const mapped = origToNew.get(origSeq);
    if (mapped) mapped.push(newSeq);
    else origToNew.set(origSeq, [newSeq]);
  }

  return {
    events: result,
    repaired: true,
    stats: {
      originalCount: events.length,
      repairedCount: result.length,
      droppedDuplicates,
      droppedRedundantTurnEnds,
      resequenced,
    },
  };
}
