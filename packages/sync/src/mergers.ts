import type { FileMerger, FileMergeResult } from "./types.js";

const MEMORY_OP_VERSION = 1;
const MEMORY_ENTRIES_PATH_RE = /^\.spherse\/agents\/[^/]+\/memory\/entries\.jsonl$/i;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

interface UpsertRecord {
  v: number;
  op: "upsert";
  opId: string;
  id: string;
  time: number;
  content: string;
  tags: string[];
  kind: string;
  source: string | null;
  createdAt: number;
  updatedAt: number;
}

interface DeleteRecord {
  v: number;
  op: "delete";
  opId: string;
  id: string;
  time: number;
}

type OpRecord = UpsertRecord | DeleteRecord;

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOpLine(
  line: string,
): { ok: true; record: OpRecord } | { ok: false; unsupportedVersion?: number } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { ok: false };
  }
  if (!isObjectRecord(parsed)) return { ok: false };
  const v = typeof parsed.v === "number" ? parsed.v : 1;
  if (!Number.isInteger(v) || v < 1) return { ok: false };
  if (v > MEMORY_OP_VERSION) return { ok: false, unsupportedVersion: v };
  if (
    typeof parsed.opId !== "string" ||
    parsed.opId.length === 0 ||
    typeof parsed.id !== "string" ||
    parsed.id.length === 0 ||
    typeof parsed.time !== "number"
  ) {
    return { ok: false };
  }
  if (parsed.op === "delete") {
    return {
      ok: true,
      record: {
        v,
        op: "delete",
        opId: parsed.opId,
        id: parsed.id,
        time: parsed.time,
      },
    };
  }
  if (
    parsed.op === "upsert" &&
    typeof parsed.content === "string" &&
    typeof parsed.createdAt === "number" &&
    typeof parsed.updatedAt === "number"
  ) {
    const tags = Array.isArray(parsed.tags)
      ? parsed.tags.filter((t): t is string => typeof t === "string" && t.length > 0)
      : [];
    return {
      ok: true,
      record: {
        v,
        op: "upsert",
        opId: parsed.opId,
        id: parsed.id,
        time: parsed.time,
        content: parsed.content,
        tags,
        kind: typeof parsed.kind === "string" && parsed.kind.length > 0 ? parsed.kind : "fact",
        source: typeof parsed.source === "string" ? parsed.source : null,
        createdAt: parsed.createdAt,
        updatedAt: parsed.updatedAt,
      },
    };
  }
  return { ok: false };
}

function parseJsonlBytes(
  bytes: Uint8Array,
): { ok: true; records: OpRecord[] } | { ok: false } {
  let raw: string;
  try {
    raw = textDecoder.decode(bytes);
  } catch {
    return { ok: false };
  }
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    return { ok: true, records: [] };
  }
  const records: OpRecord[] = [];
  for (const line of lines) {
    const parsed = parseOpLine(line);
    if (!parsed.ok) {
      if (parsed.unsupportedVersion !== undefined) return { ok: false };
      continue;
    }
    records.push(parsed.record);
  }
  if (records.length === 0) {
    return { ok: false };
  }
  return { ok: true, records };
}

function recordTimestamp(record: OpRecord): number {
  return record.op === "upsert" ? record.updatedAt : record.time;
}

function compareWinner(candidate: OpRecord, current: OpRecord): number {
  const tsDiff = recordTimestamp(candidate) - recordTimestamp(current);
  if (tsDiff !== 0) return tsDiff;
  if (candidate.op !== current.op) {
    return candidate.op === "delete" ? 1 : -1;
  }
  if (candidate.opId === current.opId) return 0;
  return candidate.opId > current.opId ? 1 : -1;
}

export const memoryEntriesMerger: FileMerger = {
  name: "memory-entries-jsonl",
  matches(relPath: string): boolean {
    return MEMORY_ENTRIES_PATH_RE.test(relPath);
  },
  merge({ local, remote }): FileMergeResult {
    const parsedLocal = parseJsonlBytes(local);
    const parsedRemote = parseJsonlBytes(remote);
    if (!parsedLocal.ok || !parsedRemote.ok) {
      return { kind: "conflict" };
    }

    const byOpId = new Map<string, OpRecord>();
    for (const rec of parsedLocal.records) {
      byOpId.set(rec.opId, rec);
    }
    for (const rec of parsedRemote.records) {
      byOpId.set(rec.opId, rec);
    }

    const winnersById = new Map<string, OpRecord>();
    for (const rec of byOpId.values()) {
      const existing = winnersById.get(rec.id);
      if (!existing || compareWinner(rec, existing) > 0) {
        winnersById.set(rec.id, rec);
      }
    }

    const ordered = [...winnersById.values()].sort((a, b) => {
      if (a.op !== b.op) return a.op === "upsert" ? -1 : 1;
      if (a.op === "upsert" && b.op === "upsert") {
        if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
      } else {
        if (a.time !== b.time) return a.time - b.time;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    const content =
      ordered.length > 0 ? `${ordered.map((rec) => JSON.stringify(rec)).join("\n")}\n` : "";
    return {
      kind: "merged",
      bytes: textEncoder.encode(content),
    };
  },
};

export class FileMergerRegistry {
  private readonly mergers: FileMerger[];

  constructor(initial: readonly FileMerger[] = [memoryEntriesMerger]) {
    this.mergers = [...initial];
  }

  register(merger: FileMerger): void {
    this.mergers.push(merger);
  }

  find(relPath: string): FileMerger | undefined {
    return this.mergers.find((m) => m.matches(relPath));
  }
}
