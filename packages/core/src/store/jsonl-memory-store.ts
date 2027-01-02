import { NotFoundError, StoreClosedError, ValidationError } from "../errors.js";
import { createSilentLogger, type Logger } from "../logger.js";
import { join } from "../utils/paths.js";
import { uuid } from "../utils/random.js";
import type { FileWriteMutex } from "../utils/file-write-mutex.js";
import { isMissingFileError, type FsPort } from "./fs-port.js";
import {
  CORE_FILE,
  ENTRIES_FILE,
  LIST_LIMIT,
  MAX_CORE_CHARS,
  MAX_ENTRY_CONTENT_CHARS,
  MEMORY_DIR,
  normalizeTags,
  SEARCH_LIMIT,
  type MemoryEntry,
  type MemoryEntryPatch,
  type MemoryStorePort,
} from "./memory-port.js";

export const MEMORY_OP_VERSION = 1;
const DEFAULT_TOMBSTONE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const DEFAULT_COMPACT_MIN_LINES = 200;
const DEFAULT_COMPACT_MIN_BYTES = 256 * 1024;
const textEncoder = new TextEncoder();

interface UpsertOpRecord {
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

interface DeleteOpRecord {
  v: number;
  op: "delete";
  opId: string;
  id: string;
  time: number;
}

type MemoryOpRecord = UpsertOpRecord | DeleteOpRecord;

interface EntryState {
  entry: MemoryEntry;
  order: number;
  opId: string;
}

interface TombstoneState {
  deletedAt: number;
  opId: string;
}

export interface JsonlMemoryStoreOptions {
  relCorePath?: string;
  logger?: Logger;
  fileWriteMutex?: FileWriteMutex;
  tombstoneRetentionMs?: number;
  compactMinLines?: number;
  compactMinBytes?: number;
}

function utf8Bytes(text: string): number {
  return textEncoder.encode(text).byteLength;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertEntryContent(content: string): void {
  if (content.trim().length === 0) {
    throw new ValidationError("memory content must not be empty");
  }
  if (content.length > MAX_ENTRY_CONTENT_CHARS) {
    throw new ValidationError(
      `memory content exceeds ${MAX_ENTRY_CONTENT_CHARS} characters; split it into smaller entries`,
    );
  }
}

function assertCoreContent(content: string): void {
  if (content.length > MAX_CORE_CHARS) {
    throw new ValidationError(
      `core memory exceeds ${MAX_CORE_CHARS} characters; prune it or move granular facts into memory_save`,
    );
  }
}

function cloneEntry(entry: MemoryEntry): MemoryEntry {
  return {
    ...entry,
    ...(entry.tags ? { tags: [...entry.tags] } : {}),
  };
}

function parseOpLine(line: string): { ok: true; record: MemoryOpRecord } | { ok: false; unsupportedVersion?: number } {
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

export class JsonlMemoryStore implements MemoryStorePort {
  private readonly fsPort: FsPort;
  private readonly relMemoryDir: string;
  private readonly relCorePath: string;
  private readonly relEntriesPath: string;
  private readonly logger: Logger;
  private readonly fileWriteMutex?: FileWriteMutex;
  private readonly tombstoneRetentionMs: number;
  private readonly compactMinLines: number;
  private readonly compactMinBytes: number;
  private readonly entries = new Map<string, EntryState>();
  private readonly tombstones = new Map<string, TombstoneState>();
  private nextOrder = 1;
  private totalLines = 0;
  private fileBytes = 0;
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private entriesWriteChain: Promise<unknown> = Promise.resolve();
  private coreWriteChain: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(
    fsPort: FsPort,
    relAgentDir: string,
    options: JsonlMemoryStoreOptions = {},
  ) {
    this.fsPort = fsPort;
    this.relMemoryDir = join(relAgentDir, MEMORY_DIR);
    this.relCorePath = options.relCorePath ?? join(this.relMemoryDir, CORE_FILE);
    this.relEntriesPath = join(this.relMemoryDir, ENTRIES_FILE);
    this.logger = options.logger ?? createSilentLogger();
    this.fileWriteMutex = options.fileWriteMutex;
    this.tombstoneRetentionMs = options.tombstoneRetentionMs ?? DEFAULT_TOMBSTONE_RETENTION_MS;
    this.compactMinLines = options.compactMinLines ?? DEFAULT_COMPACT_MIN_LINES;
    this.compactMinBytes = options.compactMinBytes ?? DEFAULT_COMPACT_MIN_BYTES;
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new StoreClosedError("Memory store is closed");
    }
  }

  private enqueueEntriesOp<T>(fn: () => Promise<T>): Promise<T> {
    const run = () => (this.fileWriteMutex ? this.fileWriteMutex.run(this.relEntriesPath, fn) : fn());
    const next = this.entriesWriteChain.then(run, run);
    this.entriesWriteChain = next.catch(() => undefined);
    return next;
  }

  private enqueueCoreWrite<T>(fn: () => Promise<T>): Promise<T> {
    const run = () => (this.fileWriteMutex ? this.fileWriteMutex.run(this.relCorePath, fn) : fn());
    const next = this.coreWriteChain.then(run, run);
    this.coreWriteChain = next.catch(() => undefined);
    return next;
  }

  private async writeEntriesAtomic(content: string): Promise<void> {
    await this.fsPort.mkdirp(this.relMemoryDir);
    if (this.fsPort.capabilities.atomicRename) {
      const tmpPath = `${this.relEntriesPath}.spmem.tmp`;
      await this.fsPort.writeFile(tmpPath, content);
      await this.fsPort.rename(tmpPath, this.relEntriesPath);
      return;
    }
    await this.fsPort.writeFile(this.relEntriesPath, content);
  }

  private async ensureLoaded(): Promise<void> {
    this.assertOpen();
    if (this.loaded) return;
    if (!this.loadPromise) {
      this.loadPromise = this.enqueueEntriesOp(() => this.loadEntriesUnlocked()).finally(() => {
        this.loadPromise = null;
      });
    }
    await this.loadPromise;
    this.assertOpen();
  }

  private async loadEntriesUnlocked(): Promise<void> {
    if (this.loaded) return;
    let raw: string;
    try {
      raw = await this.fsPort.readFile(this.relEntriesPath);
    } catch (err) {
      if (isMissingFileError(err)) {
        this.loaded = true;
        return;
      }
      this.logger.error(
        { err, path: this.relEntriesPath },
        "failed to read memory entries; keeping file untouched",
      );
      throw err;
    }

    const hasTrailingNewline = raw.endsWith("\n");
    const lines = raw.split("\n");
    if (hasTrailingNewline) lines.pop();

    const seenOpIds = new Set<string>();
    const validLines: string[] = [];
    const parsedOps: MemoryOpRecord[] = [];
    let corruptLineCount = 0;
    let needsTrimRewrite = false;

    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = lines[i];
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (line.trim().length === 0) continue;
      const parsed = parseOpLine(line);
      if (!parsed.ok) {
        if (parsed.unsupportedVersion !== undefined) {
          throw new Error(
            `Cannot read memory op with version=${parsed.unsupportedVersion}; current code supports up to ${MEMORY_OP_VERSION}. Please upgrade the app.`,
          );
        }
        corruptLineCount += 1;
        if (i === lines.length - 1) {
          if (validLines.length > 0) {
            needsTrimRewrite = true;
            this.logger.warn({ path: this.relEntriesPath }, "repaired torn trailing line in memory entries.jsonl");
          }
          break;
        }
        this.logger.warn({ path: this.relEntriesPath, line: i + 1 }, "skipping corrupt line in memory entries.jsonl");
        continue;
      }
      validLines.push(line);
      if (seenOpIds.has(parsed.record.opId)) continue;
      seenOpIds.add(parsed.record.opId);
      parsedOps.push(parsed.record);
    }

    if (validLines.length === 0 && corruptLineCount > 0) {
      const backup = `${this.relEntriesPath}.corrupt-${Date.now()}`;
      try {
        await this.fsPort.rename(this.relEntriesPath, backup);
      } catch (renameErr) {
        this.logger.error(
          { renameErr, path: this.relEntriesPath, corruptLines: corruptLineCount },
          "failed to isolate corrupt memory entries; keeping file untouched",
        );
        throw renameErr;
      }
      this.logger.warn(
        { path: this.relEntriesPath, backup, corruptLines: corruptLineCount },
        "memory entries corrupt, isolated and reset",
      );
      this.entries.clear();
      this.tombstones.clear();
      this.nextOrder = 1;
      this.totalLines = 0;
      this.fileBytes = 0;
      this.loaded = true;
      return;
    }

    if (!hasTrailingNewline && validLines.length > 0) {
      needsTrimRewrite = true;
    }

    let finalBytes: number;
    if (needsTrimRewrite) {
      const clean = validLines.length > 0 ? `${validLines.join("\n")}\n` : "";
      await this.writeEntriesAtomic(clean);
      finalBytes = utf8Bytes(clean);
    } else {
      finalBytes = utf8Bytes(raw);
    }

    this.entries.clear();
    this.tombstones.clear();
    this.nextOrder = 1;
    for (const op of parsedOps) {
      this.applyOp(op);
    }
    this.totalLines = validLines.length;
    this.fileBytes = finalBytes;
    this.loaded = true;
  }

  private currentStateOf(id: string): { ts: number; kind: "upsert" | "delete"; opId: string } | null {
    const active = this.entries.get(id);
    if (active) return { ts: active.entry.updatedAt, kind: "upsert", opId: active.opId };
    const tomb = this.tombstones.get(id);
    return tomb ? { ts: tomb.deletedAt, kind: "delete", opId: tomb.opId } : null;
  }

  private shouldReplace(
    current: { ts: number; kind: "upsert" | "delete"; opId: string } | null,
    candidateTs: number,
    candidateKind: "upsert" | "delete",
    candidateOpId: string,
  ): boolean {
    if (!current) return true;
    if (candidateTs !== current.ts) return candidateTs > current.ts;
    if (candidateKind !== current.kind) return candidateKind === "delete";
    return candidateOpId >= current.opId;
  }

  private applyOp(op: MemoryOpRecord): void {
    const current = this.currentStateOf(op.id);
    if (op.op === "upsert") {
      if (!this.shouldReplace(current, op.updatedAt, "upsert", op.opId)) return;
      const existing = this.entries.get(op.id);
      const order = existing ? existing.order : this.nextOrder++;
      this.tombstones.delete(op.id);
      this.entries.set(op.id, {
        order,
        opId: op.opId,
        entry: {
          id: op.id,
          content: op.content,
          tags: op.tags.length > 0 ? op.tags : undefined,
          kind: op.kind,
          source: op.source ?? undefined,
          createdAt: op.createdAt,
          updatedAt: op.updatedAt,
        },
      });
      return;
    }
    if (!this.shouldReplace(current, op.time, "delete", op.opId)) return;
    this.entries.delete(op.id);
    this.tombstones.set(op.id, { deletedAt: op.time, opId: op.opId });
  }

  private async maybeCompactUnlocked(): Promise<void> {
    if (
      this.totalLines <= Math.max(this.compactMinLines, this.entries.size * 4) ||
      this.fileBytes <= this.compactMinBytes
    ) {
      return;
    }
    try {
      const now = Date.now();
      const liveOrdered = [...this.entries.values()].sort((a, b) => a.order - b.order);
      const lines: string[] = [];
      for (const state of liveOrdered) {
        const record: UpsertOpRecord = {
          v: MEMORY_OP_VERSION,
          op: "upsert",
          opId: state.opId,
          id: state.entry.id,
          time: state.entry.updatedAt,
          content: state.entry.content,
          tags: state.entry.tags ?? [],
          kind: state.entry.kind,
          source: state.entry.source ?? null,
          createdAt: state.entry.createdAt,
          updatedAt: state.entry.updatedAt,
        };
        lines.push(JSON.stringify(record));
      }
      for (const [id, tomb] of this.tombstones) {
        if (now - tomb.deletedAt > this.tombstoneRetentionMs) {
          this.tombstones.delete(id);
          continue;
        }
        const record: DeleteOpRecord = {
          v: MEMORY_OP_VERSION,
          op: "delete",
          opId: tomb.opId,
          id,
          time: tomb.deletedAt,
        };
        lines.push(JSON.stringify(record));
      }
      const content = lines.length > 0 ? `${lines.join("\n")}\n` : "";
      await this.writeEntriesAtomic(content);
      this.totalLines = lines.length;
      this.fileBytes = utf8Bytes(content);
    } catch (err) {
      this.logger.warn({ err, path: this.relEntriesPath }, "memory entries compaction failed, keeping log as-is");
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    const inflight: Promise<unknown>[] = [this.entriesWriteChain, this.coreWriteChain];
    if (this.loadPromise) inflight.push(this.loadPromise);
    await Promise.allSettled(inflight);
  }

  private async readCoreFile(): Promise<string> {
    try {
      return await this.fsPort.readFile(this.relCorePath);
    } catch (err) {
      if (isMissingFileError(err)) return "";
      throw err;
    }
  }

  private async writeCoreFile(content: string): Promise<void> {
    const segments = this.relCorePath.split("/");
    const dir = segments.slice(0, -1).join("/");
    if (dir) await this.fsPort.mkdirp(dir);
    await this.fsPort.writeFile(this.relCorePath, content);
  }

  async getCore(): Promise<string> {
    this.assertOpen();
    return this.readCoreFile();
  }

  async saveCore(content: string): Promise<void> {
    this.assertOpen();
    assertCoreContent(content);
    await this.enqueueCoreWrite(async () => {
      this.assertOpen();
      await this.writeCoreFile(content);
    });
  }

  async appendCore(content: string): Promise<string> {
    this.assertOpen();
    const piece = content.trim();
    if (piece.length === 0) {
      throw new ValidationError("core memory append content must not be empty");
    }
    return this.enqueueCoreWrite(async () => {
      this.assertOpen();
      const current = await this.readCoreFile();
      const next = current.length === 0 ? piece : `${current}\n${piece}`;
      assertCoreContent(next);
      await this.writeCoreFile(next);
      return next;
    });
  }

  async count(): Promise<number> {
    await this.ensureLoaded();
    return this.entries.size;
  }

  async list(limit = LIST_LIMIT): Promise<MemoryEntry[]> {
    await this.ensureLoaded();
    return [...this.entries.values()]
      .sort((a, b) => (b.entry.createdAt - a.entry.createdAt) || (b.order - a.order))
      .slice(0, limit)
      .map((state) => cloneEntry(state.entry));
  }

  async save(content: string, tags?: string[]): Promise<MemoryEntry> {
    this.assertOpen();
    assertEntryContent(content);
    const normTags = normalizeTags(tags);
    await this.ensureLoaded();
    return this.enqueueEntriesOp(async () => {
      this.assertOpen();
      const now = Date.now();
      const id = uuid();
      const op: UpsertOpRecord = {
        v: MEMORY_OP_VERSION,
        op: "upsert",
        opId: uuid(),
        id,
        time: now,
        content,
        tags: normTags ?? [],
        kind: "fact",
        source: null,
        createdAt: now,
        updatedAt: now,
      };
      const line = `${JSON.stringify(op)}\n`;
      await this.fsPort.mkdirp(this.relMemoryDir);
      await this.fsPort.appendFile(this.relEntriesPath, line);
      this.totalLines += 1;
      this.fileBytes += utf8Bytes(line);
      this.applyOp(op);
      await this.maybeCompactUnlocked();
      return cloneEntry(this.entries.get(id)!.entry);
    });
  }

  async update(id: string, patch: MemoryEntryPatch): Promise<MemoryEntry> {
    this.assertOpen();
    if (patch.content === undefined && patch.tags === undefined) {
      throw new ValidationError("memory entry patch must set content or tags");
    }
    if (patch.content !== undefined) assertEntryContent(patch.content);
    const nextTagsInput = patch.tags !== undefined ? normalizeTags(patch.tags) : undefined;
    await this.ensureLoaded();
    return this.enqueueEntriesOp(async () => {
      this.assertOpen();
      const existing = this.entries.get(id);
      if (!existing) throw new NotFoundError(`memory entry "${id}" not found`);
      const content = patch.content !== undefined ? patch.content : existing.entry.content;
      const tags = patch.tags !== undefined ? nextTagsInput : existing.entry.tags;
      const now = Math.max(Date.now(), existing.entry.updatedAt + 1);
      const op: UpsertOpRecord = {
        v: MEMORY_OP_VERSION,
        op: "upsert",
        opId: uuid(),
        id,
        time: now,
        content,
        tags: tags ?? [],
        kind: existing.entry.kind,
        source: existing.entry.source ?? null,
        createdAt: existing.entry.createdAt,
        updatedAt: now,
      };
      const line = `${JSON.stringify(op)}\n`;
      await this.fsPort.mkdirp(this.relMemoryDir);
      await this.fsPort.appendFile(this.relEntriesPath, line);
      this.totalLines += 1;
      this.fileBytes += utf8Bytes(line);
      this.applyOp(op);
      await this.maybeCompactUnlocked();
      return cloneEntry(this.entries.get(id)!.entry);
    });
  }

  async deleteEntry(id: string): Promise<void> {
    this.assertOpen();
    await this.ensureLoaded();
    await this.enqueueEntriesOp(async () => {
      this.assertOpen();
      const existing = this.entries.get(id);
      if (!existing) throw new NotFoundError(`memory entry "${id}" not found`);
      const now = Math.max(Date.now(), existing.entry.updatedAt + 1);
      const op: DeleteOpRecord = {
        v: MEMORY_OP_VERSION,
        op: "delete",
        opId: uuid(),
        id,
        time: now,
      };
      const line = `${JSON.stringify(op)}\n`;
      await this.fsPort.mkdirp(this.relMemoryDir);
      await this.fsPort.appendFile(this.relEntriesPath, line);
      this.totalLines += 1;
      this.fileBytes += utf8Bytes(line);
      this.applyOp(op);
      await this.maybeCompactUnlocked();
    });
  }

  async search(query: string, limit = SEARCH_LIMIT): Promise<MemoryEntry[]> {
    await this.ensureLoaded();
    const q = query.trim();
    if (!q) return this.list(limit);
    const terms = q.split(/\s+/).map((term) => term.toLowerCase());
    return [...this.entries.values()]
      .sort((a, b) => (b.entry.updatedAt - a.entry.updatedAt) || (b.order - a.order))
      .filter((state) => {
        const haystack = `${state.entry.content}\n${(state.entry.tags ?? []).join(" ")}`.toLowerCase();
        return terms.every((term) => haystack.includes(term));
      })
      .slice(0, limit)
      .map((state) => cloneEntry(state.entry));
  }
}
