import type { SessionInfo } from "../types.js";
import type { SessionEvent } from "../services/sessions/events.js";
import { EVENT_SCHEMA_VERSION } from "../services/sessions/events.js";
import { collectAbandonedSeqs } from "../services/sessions/fold.js";
import { matchMessageData, type MessageSearchHit } from "../services/sessions/search.js";
import { ConflictError, StoreClosedError, ValidationError } from "../errors.js";
import { createSilentLogger, type Logger } from "../logger.js";
import { join } from "../utils/paths.js";
import { uuid } from "../utils/random.js";
import { isMissingFileError, type FsPort } from "./fs-port.js";
import {
  hasNonMonotonicSeq,
  reconcileSessionEventSequence,
  type SessionEventRepairStats,
} from "./session-event-repair.js";
import type { SessionChangeAction, SessionChangePayload, SessionStorePort } from "./session-port.js";

export const SESSIONS_DIR = "sessions";
export const SESSION_META_FILE = "meta.json";
export const SESSION_META_FORMAT_VERSION = 1;
export const SESSION_CHUNK_MAX_BYTES = 1024 * 1024;
export const SESSION_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

const CHUNK_FILE_RE = /^(\d+)\.jsonl$/;
const SEARCH_CONCURRENCY = 6;
const DEFAULT_META_FLUSH_INTERVAL_MS = 5_000;
const DEFAULT_MAX_CACHED_SESSIONS = 256;
const textEncoder = new TextEncoder();

export interface SessionMetaRecord {
  formatVersion: number;
  id: string;
  agentId: string;
  title: string | null;
  titleUpdatedAt: number;
  status: "active" | "archived";
  statusUpdatedAt: number;
  source: "manual" | "triggered";
  createdAt: number;
  updatedAt: number;
  parentSessionId: string | null;
  forkSeq: number | null;
}

interface EventLineEnvelope {
  schemaVersion: number;
  seq: number;
  type: string;
  time: number;
  data: unknown;
}

interface ChunkRef {
  startSeq: number;
  relPath: string;
  bytes: number;
}

interface SessionCacheEntry {
  chunks: ChunkRef[];
  lastSeq?: number;
}

export interface JsonlSessionStoreOptions {
  logger?: Logger;
  onSessionChange?: (payload: SessionChangePayload) => void;
  maxChunkBytes?: number;
  metaFlushIntervalMs?: number;
  maxCachedSessions?: number;
}

function normalizeMetaFlushIntervalMs(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_META_FLUSH_INTERVAL_MS;
  return value <= 0 ? 0 : Math.floor(value);
}

function normalizeMaxCachedSessions(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_MAX_CACHED_SESSIONS;
  return Math.max(1, Math.floor(value));
}

function lruGet<V>(map: Map<string, V>, key: string): V | undefined {
  const value = map.get(key);
  if (value === undefined) return undefined;
  map.delete(key);
  map.set(key, value);
  return value;
}

function lruSet<V>(map: Map<string, V>, key: string, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function formatSessionChunkName(startSeq: number): string {
  return `${String(startSeq).padStart(8, "0")}.jsonl`;
}

export function serializeSessionEventLine(event: SessionEvent, schemaVersion: number): string {
  return JSON.stringify({
    schemaVersion,
    seq: event.seq,
    type: event.type,
    time: event.time,
    data: event.data,
  });
}

function utf8Bytes(text: string): number {
  return textEncoder.encode(text).byteLength;
}

function assertValidSessionId(sessionId: string): void {
  if (!SESSION_ID_RE.test(sessionId)) {
    throw new ValidationError(`Invalid session id: "${sessionId}"`);
  }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMetaRecord(raw: string, fallbackAgentId: string): SessionMetaRecord {
  const parsed: unknown = JSON.parse(raw);
  if (!isObjectRecord(parsed)) {
    throw new Error("Session meta.json must be an object");
  }
  const formatVersion = typeof parsed.formatVersion === "number" ? parsed.formatVersion : 1;
  if (!Number.isInteger(formatVersion) || formatVersion < 1) {
    throw new Error(`Invalid session meta formatVersion: ${String(parsed.formatVersion)}`);
  }
  if (formatVersion > SESSION_META_FORMAT_VERSION) {
    throw new Error(
      `Cannot read session metadata with formatVersion=${formatVersion}; current code supports up to ${SESSION_META_FORMAT_VERSION}. Please upgrade the app.`,
    );
  }
  if (
    typeof parsed.id !== "string" ||
    !SESSION_ID_RE.test(parsed.id) ||
    typeof parsed.createdAt !== "number" ||
    typeof parsed.updatedAt !== "number"
  ) {
    throw new Error("Session meta.json is missing required fields");
  }
  const status = parsed.status === "archived" ? "archived" : "active";
  const source = parsed.source === "triggered" ? "triggered" : "manual";
  return {
    formatVersion,
    id: parsed.id,
    agentId: typeof parsed.agentId === "string" && parsed.agentId.length > 0 ? parsed.agentId : fallbackAgentId,
    title: typeof parsed.title === "string" ? parsed.title : null,
    titleUpdatedAt: typeof parsed.titleUpdatedAt === "number" ? parsed.titleUpdatedAt : parsed.updatedAt,
    status,
    statusUpdatedAt: typeof parsed.statusUpdatedAt === "number" ? parsed.statusUpdatedAt : parsed.updatedAt,
    source,
    createdAt: parsed.createdAt,
    updatedAt: parsed.updatedAt,
    parentSessionId: typeof parsed.parentSessionId === "string" ? parsed.parentSessionId : null,
    forkSeq: typeof parsed.forkSeq === "number" ? parsed.forkSeq : null,
  };
}

function parseEventEnvelope(line: string): { ok: true; event: SessionEvent } | { ok: false; unsupportedVersion?: number } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { ok: false };
  }
  if (!isObjectRecord(parsed)) return { ok: false };
  const schemaVersion = typeof parsed.schemaVersion === "number" ? parsed.schemaVersion : 1;
  if (!Number.isInteger(schemaVersion) || schemaVersion < 1) return { ok: false };
  if (schemaVersion > EVENT_SCHEMA_VERSION) {
    return { ok: false, unsupportedVersion: schemaVersion };
  }
  if (
    typeof parsed.seq !== "number" ||
    !Number.isInteger(parsed.seq) ||
    parsed.seq < 0 ||
    typeof parsed.type !== "string" ||
    parsed.type.length === 0 ||
    typeof parsed.time !== "number" ||
    !("data" in parsed)
  ) {
    return { ok: false };
  }
  const envelope = parsed as unknown as EventLineEnvelope;
  return {
    ok: true,
    event: {
      type: envelope.type as SessionEvent["type"],
      seq: envelope.seq,
      time: envelope.time,
      data: envelope.data,
    } as SessionEvent,
  };
}

interface ParsedChunkResult {
  events: SessionEvent[];
  needsRewrite: boolean;
  cleanContent: string;
  discardedBytes: number;
}

function parseChunkText(
  raw: string,
  isLastChunk: boolean,
  sessionId: string,
  chunkRelPath: string,
): ParsedChunkResult {
  if (raw.length === 0) {
    return { events: [], needsRewrite: false, cleanContent: "", discardedBytes: 0 };
  }
  const hasTrailingNewline = raw.endsWith("\n");
  const split = raw.split("\n");
  if (hasTrailingNewline) split.pop();

  const events: SessionEvent[] = [];
  const validLines: string[] = [];
  let discardedBytes = 0;
  let hadTrailingEmptyLine = false;

  for (let i = 0; i < split.length; i += 1) {
    const rawLine = split[i];
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.length === 0) {
      if (isLastChunk && i === split.length - 1) {
        hadTrailingEmptyLine = true;
        continue;
      }
      throw new Error(`Corrupt empty line in ${chunkRelPath} for session ${sessionId}`);
    }
    const parsed = parseEventEnvelope(line);
    if (!parsed.ok) {
      if (parsed.unsupportedVersion !== undefined) {
        throw new Error(
          `Cannot read event with schema_version=${parsed.unsupportedVersion}; current code supports up to ${EVENT_SCHEMA_VERSION}. Please upgrade the app.`,
        );
      }
      if (isLastChunk && i === split.length - 1) {
        discardedBytes = utf8Bytes(line);
        break;
      }
      throw new Error(`Corrupt event log line in ${chunkRelPath} for session ${sessionId}`);
    }
    events.push(parsed.event);
    validLines.push(line);
  }

  const cleanContent = validLines.length > 0 ? `${validLines.join("\n")}\n` : "";
  const needsRewrite =
    isLastChunk &&
    (discardedBytes > 0 || hadTrailingEmptyLine || (!hasTrailingNewline && validLines.length > 0));
  return { events, needsRewrite, cleanContent, discardedBytes };
}

export class JsonlSessionStore implements SessionStorePort {
  private readonly fsPort: FsPort;
  private readonly relSessionsRoot: string;
  private readonly agentId: string;
  private readonly logger: Logger;
  private readonly onSessionChange?: (payload: SessionChangePayload) => void;
  private readonly maxChunkBytes: number;
  private readonly metaFlushIntervalMs: number;
  private readonly maxCachedSessions: number;
  private readonly sessions = new Map<string, SessionMetaRecord>();
  private readonly sessionCache = new Map<string, SessionCacheEntry>();
  private readonly metaPersistedAt = new Map<string, number>();
  private readonly dirtyMetaVersions = new Map<string, number>();
  private readonly sessionQueues = new Map<string, Promise<unknown>>();
  private metaLoaded = false;
  private metaLoadPromise: Promise<void> | null = null;
  private metaFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private metaFlushPromise: Promise<void> | null = null;
  private closePromise: Promise<void> | null = null;
  private closed = false;

  constructor(
    fsPort: FsPort,
    relAgentDir: string,
    agentId: string,
    options: JsonlSessionStoreOptions = {},
  ) {
    this.fsPort = fsPort;
    this.relSessionsRoot = join(relAgentDir, SESSIONS_DIR);
    this.agentId = agentId;
    this.logger = options.logger ?? createSilentLogger();
    this.onSessionChange = options.onSessionChange;
    this.maxChunkBytes = options.maxChunkBytes ?? SESSION_CHUNK_MAX_BYTES;
    this.metaFlushIntervalMs = normalizeMetaFlushIntervalMs(options.metaFlushIntervalMs);
    this.maxCachedSessions = normalizeMaxCachedSessions(options.maxCachedSessions);
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new StoreClosedError(`Session store for agent "${this.agentId}" is closed`);
    }
  }

  private sessionDir(sessionId: string): string {
    return join(this.relSessionsRoot, sessionId);
  }

  private metaPath(sessionId: string): string {
    return join(this.sessionDir(sessionId), SESSION_META_FILE);
  }

  private enqueueSession<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.sessionQueues.get(sessionId) ?? Promise.resolve();
    const task = previous.then(fn, fn);
    const cleanup = (): void => {
      if (this.sessionQueues.get(sessionId) === task) {
        this.sessionQueues.delete(sessionId);
      }
    };
    task.then(cleanup, cleanup);
    this.sessionQueues.set(sessionId, task);
    return task;
  }

  private async ensureMetaLoaded(): Promise<void> {
    this.assertOpen();
    if (this.metaLoaded) return;
    if (!this.metaLoadPromise) {
      this.metaLoadPromise = this.loadAllMeta().finally(() => {
        this.metaLoadPromise = null;
      });
    }
    await this.metaLoadPromise;
    this.assertOpen();
  }

  private async loadAllMeta(): Promise<void> {
    let entries;
    try {
      entries = await this.fsPort.readdir(this.relSessionsRoot);
    } catch (err) {
      if (isMissingFileError(err)) {
        this.metaLoaded = true;
        return;
      }
      throw err;
    }
    for (const entry of entries) {
      if (!entry.isDirectory || !SESSION_ID_RE.test(entry.name)) continue;
      if (this.sessions.has(entry.name)) continue;
      try {
        const raw = await this.fsPort.readFile(this.metaPath(entry.name));
        const meta = parseMetaRecord(raw, this.agentId);
        if (meta.id !== entry.name) {
          this.logger.warn(
            { sessionDir: entry.name, metaId: meta.id },
            "skipping session metadata with mismatched directory id",
          );
          continue;
        }
        this.sessions.set(meta.id, meta);
      } catch (err) {
        this.logger.warn({ err, sessionDir: entry.name }, "skipping unreadable session metadata");
      }
    }
    this.metaLoaded = true;
  }

  private emitSessionChange(sessionId: string, action: SessionChangeAction): void {
    this.onSessionChange?.({ agentId: this.agentId, sessionId, action });
  }

  private toSessionInfo(meta: SessionMetaRecord): SessionInfo {
    return {
      id: meta.id,
      agentId: this.agentId,
      title: meta.title ?? undefined,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      status: meta.status,
      source: meta.source,
    };
  }

  private activeSessionsSorted(): SessionMetaRecord[] {
    return [...this.sessions.values()]
      .filter((row) => row.status === "active")
      .sort((a, b) => (b.updatedAt - a.updatedAt) || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0));
  }

  private async writeTextAtomic(relPath: string, content: string, tmpSuffix: string): Promise<void> {
    if (this.fsPort.capabilities.atomicRename) {
      const tmpPath = `${relPath}${tmpSuffix}`;
      await this.fsPort.writeFile(tmpPath, content);
      await this.fsPort.rename(tmpPath, relPath);
      return;
    }
    await this.fsPort.writeFile(relPath, content);
  }

  private async writeMeta(sessionId: string, meta: SessionMetaRecord): Promise<void> {
    await this.fsPort.mkdirp(this.sessionDir(sessionId));
    const serialized = `${JSON.stringify({ ...meta, agentId: this.agentId }, null, 2)}\n`;
    await this.writeTextAtomic(this.metaPath(sessionId), serialized, ".spmeta.tmp");
  }

  private async persistMetaUnlocked(sessionId: string, meta: SessionMetaRecord): Promise<void> {
    await this.writeMeta(sessionId, meta);
    lruSet(this.metaPersistedAt, sessionId, Date.now(), this.maxCachedSessions);
    this.dirtyMetaVersions.delete(sessionId);
  }

  private scheduleMetaFlush(): void {
    if (
      this.metaFlushTimer !== null ||
      this.metaFlushPromise !== null ||
      this.closed ||
      this.metaFlushIntervalMs <= 0
    ) {
      return;
    }
    const timer = setTimeout(() => {
      this.metaFlushTimer = null;
      this.triggerMetaFlush();
    }, this.metaFlushIntervalMs);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as { unref?: () => void }).unref?.();
    }
    this.metaFlushTimer = timer;
  }

  private triggerMetaFlush(): void {
    let task: Promise<void> | null = null;
    task = this.flushDirtyMetas()
      .then((shouldReschedule) => {
        if (this.metaFlushPromise === task) {
          this.metaFlushPromise = null;
        }
        if (shouldReschedule && !this.closed) {
          this.scheduleMetaFlush();
        }
      })
      .catch(() => {
        if (this.metaFlushPromise === task) {
          this.metaFlushPromise = null;
        }
      });
    this.metaFlushPromise = task;
  }

  private async flushDirtyMetas(): Promise<boolean> {
    if (this.dirtyMetaVersions.size === 0) return false;
    const snapshot = new Map(this.dirtyMetaVersions);
    await Promise.allSettled(
      [...snapshot.keys()].map((sessionId) =>
        this.enqueueSession(sessionId, async () => {
          if (!this.dirtyMetaVersions.has(sessionId)) return;
          const meta = this.sessions.get(sessionId);
          if (!meta) {
            this.dirtyMetaVersions.delete(sessionId);
            return;
          }
          try {
            await this.persistMetaUnlocked(sessionId, meta);
          } catch (err) {
            this.logger.warn({ err, sessionId }, "failed to flush throttled session metadata");
          }
        }),
      ),
    );
    if (this.closed) return false;
    for (const [sessionId, version] of this.dirtyMetaVersions) {
      const snapVersion = snapshot.get(sessionId);
      if (snapVersion === undefined || version > snapVersion) {
        return true;
      }
    }
    return false;
  }

  private async listChunksUnlocked(sessionId: string): Promise<ChunkRef[]> {
    const cached = lruGet(this.sessionCache, sessionId);
    if (cached) return cached.chunks;
    const dir = this.sessionDir(sessionId);
    let entries;
    try {
      entries = await this.fsPort.readdir(dir);
    } catch (err) {
      if (isMissingFileError(err)) {
        const empty: ChunkRef[] = [];
        lruSet(this.sessionCache, sessionId, { chunks: empty }, this.maxCachedSessions);
        return empty;
      }
      throw err;
    }
    const chunks: ChunkRef[] = [];
    for (const entry of entries) {
      if (entry.isDirectory) continue;
      const match = CHUNK_FILE_RE.exec(entry.name);
      if (!match) continue;
      chunks.push({
        startSeq: Number(match[1]),
        relPath: join(dir, entry.name),
        bytes: 0,
      });
    }
    chunks.sort((a, b) => a.startSeq - b.startSeq);
    if (chunks.length > 0) {
      const last = chunks[chunks.length - 1];
      const st = await this.fsPort.stat(last.relPath);
      last.bytes = st?.size ?? 0;
    }
    lruSet(this.sessionCache, sessionId, { chunks }, this.maxCachedSessions);
    return chunks;
  }

  private setCachedLastSeq(sessionId: string, lastSeq: number): void {
    const cached = lruGet(this.sessionCache, sessionId);
    if (cached) {
      cached.lastSeq = lastSeq;
    }
  }

  private hasDuplicateChunkStartSeq(chunks: readonly ChunkRef[]): boolean {
    for (let i = 1; i < chunks.length; i += 1) {
      if (chunks[i].startSeq <= chunks[i - 1].startSeq) return true;
    }
    return false;
  }

  private async readChunkUnlocked(
    sessionId: string,
    chunk: ChunkRef,
    isLastChunk: boolean,
  ): Promise<SessionEvent[]> {
    let raw: string;
    try {
      raw = await this.fsPort.readFile(chunk.relPath);
    } catch (err) {
      if (isMissingFileError(err)) return [];
      throw err;
    }
    const parsed = parseChunkText(raw, isLastChunk, sessionId, chunk.relPath);
    if (parsed.needsRewrite) {
      this.logger.warn(
        { sessionId, chunk: chunk.relPath, discardedBytes: parsed.discardedBytes },
        "repaired torn trailing line in session chunk",
      );
      await this.writeTextAtomic(chunk.relPath, parsed.cleanContent, ".sptrim.tmp");
      chunk.bytes = utf8Bytes(parsed.cleanContent);
    }
    return parsed.events;
  }

  private async maxSeqUnlocked(sessionId: string): Promise<number | null> {
    const cached = lruGet(this.sessionCache, sessionId);
    if (cached?.lastSeq !== undefined) return cached.lastSeq < 0 ? null : cached.lastSeq;
    const chunks = await this.listChunksUnlocked(sessionId);
    if (this.hasDuplicateChunkStartSeq(chunks)) {
      const repaired = await this.readAllEventsUnlocked(sessionId);
      return repaired.length > 0 ? repaired[repaired.length - 1].seq : null;
    }
    for (let i = chunks.length - 1; i >= 0; i -= 1) {
      const events = await this.readChunkUnlocked(sessionId, chunks[i], i === chunks.length - 1);
      if (events.length > 0) {
        if (hasNonMonotonicSeq(events) || events[0].seq < chunks[i].startSeq) {
          const repaired = await this.readAllEventsUnlocked(sessionId);
          return repaired.length > 0 ? repaired[repaired.length - 1].seq : null;
        }
        const lastSeq = events[events.length - 1].seq;
        this.setCachedLastSeq(sessionId, lastSeq);
        return lastSeq;
      }
    }
    this.setCachedLastSeq(sessionId, -1);
    return null;
  }

  private async persistRepairedChunksUnlocked(
    sessionId: string,
    oldChunks: readonly ChunkRef[],
    events: readonly SessionEvent[],
    stats: SessionEventRepairStats,
  ): Promise<void> {
    const ts = Date.now();
    const backups: string[] = [];
    for (const chunk of oldChunks) {
      const backupPath = `${chunk.relPath}.corrupt-${ts}`;
      try {
        await this.fsPort.copyFile(chunk.relPath, backupPath);
        backups.push(backupPath);
      } catch (err) {
        this.logger.warn(
          { err, sessionId, chunk: chunk.relPath, backupPath },
          "failed to backup corrupt session chunk before repair",
        );
      }
    }

    const dir = this.sessionDir(sessionId);
    const planned: Array<{ startSeq: number; relPath: string; content: string; bytes: number }> = [];
    let currentStartSeq = 0;
    let currentLines: string[] = [];
    let currentBytes = 0;

    const flushCurrent = (): void => {
      if (currentLines.length === 0) return;
      const content = `${currentLines.join("\n")}\n`;
      planned.push({
        startSeq: currentStartSeq,
        relPath: join(dir, formatSessionChunkName(currentStartSeq)),
        content,
        bytes: utf8Bytes(content),
      });
      currentLines = [];
      currentBytes = 0;
    };

    for (const event of events) {
      const line = serializeSessionEventLine(event, EVENT_SCHEMA_VERSION);
      const lineBytes = utf8Bytes(line) + 1;
      if (currentLines.length > 0 && currentBytes >= this.maxChunkBytes) {
        flushCurrent();
      }
      if (currentLines.length === 0) {
        currentStartSeq = event.seq;
      }
      currentLines.push(line);
      currentBytes += lineBytes;
    }
    flushCurrent();

    const oldPaths = new Set(oldChunks.map((chunk) => chunk.relPath));
    const newPaths = new Set(planned.map((chunk) => chunk.relPath));

    try {
      await this.fsPort.mkdirp(dir);
      for (const chunk of planned) {
        if (!oldPaths.has(chunk.relPath)) {
          await this.writeTextAtomic(chunk.relPath, chunk.content, ".sptrim.tmp");
        }
      }
      for (let i = planned.length - 1; i >= 0; i -= 1) {
        const chunk = planned[i];
        if (oldPaths.has(chunk.relPath)) {
          await this.writeTextAtomic(chunk.relPath, chunk.content, ".sptrim.tmp");
        }
      }
      for (const oldChunk of oldChunks) {
        if (!newPaths.has(oldChunk.relPath)) {
          await this.fsPort.unlink(oldChunk.relPath);
        }
      }
    } catch (err) {
      this.sessionCache.delete(sessionId);
      throw err;
    }

    const nextRefs: ChunkRef[] = planned.map((chunk) => ({
      startSeq: chunk.startSeq,
      relPath: chunk.relPath,
      bytes: chunk.bytes,
    }));
    lruSet(
      this.sessionCache,
      sessionId,
      { chunks: nextRefs, lastSeq: events.length > 0 ? events[events.length - 1].seq : -1 },
      this.maxCachedSessions,
    );
    this.logger.warn(
      { sessionId, ...stats, backups },
      "repaired duplicate/regressed seq in session event log",
    );
  }

  private async readAllEventsUnlocked(sessionId: string): Promise<SessionEvent[]> {
    const chunks = await this.listChunksUnlocked(sessionId);
    if (chunks.length === 0) {
      this.setCachedLastSeq(sessionId, -1);
      return [];
    }
    const rawEvents: SessionEvent[] = [];
    for (let i = 0; i < chunks.length; i += 1) {
      const chunkEvents = await this.readChunkUnlocked(sessionId, chunks[i], i === chunks.length - 1);
      rawEvents.push(...chunkEvents);
    }
    const reconciled = reconcileSessionEventSequence(rawEvents, sessionId);
    if (reconciled.repaired) {
      await this.persistRepairedChunksUnlocked(sessionId, chunks, reconciled.events, reconciled.stats);
    } else {
      this.setCachedLastSeq(
        sessionId,
        reconciled.events.length > 0 ? reconciled.events[reconciled.events.length - 1].seq : -1,
      );
    }
    const all = reconciled.events;
    if (all.length > 0) {
      const lastTime = all[all.length - 1].time;
      const session = this.sessions.get(sessionId);
      if (session && lastTime > session.updatedAt) {
        const next: SessionMetaRecord = { ...session, updatedAt: lastTime };
        this.sessions.set(sessionId, next);
        try {
          await this.persistMetaUnlocked(sessionId, next);
        } catch (err) {
          this.logger.warn({ err, sessionId }, "failed to persist repaired session updatedAt");
        }
      }
    }
    return all;
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    if (this.metaFlushTimer !== null) {
      clearTimeout(this.metaFlushTimer);
      this.metaFlushTimer = null;
    }
    this.closePromise = (async () => {
      const inflight: Promise<unknown>[] = [...this.sessionQueues.values()];
      if (this.metaLoadPromise) inflight.push(this.metaLoadPromise);
      if (this.metaFlushPromise) inflight.push(this.metaFlushPromise);
      await Promise.allSettled(inflight);
      if (this.dirtyMetaVersions.size > 0) {
        await this.flushDirtyMetas();
      }
    })();
    return this.closePromise;
  }

  async createSession(title?: string, source?: string): Promise<string> {
    await this.ensureMetaLoaded();
    const id = uuid();
    return this.enqueueSession(id, async () => {
      this.assertOpen();
      const now = Date.now();
      const record: SessionMetaRecord = {
        formatVersion: SESSION_META_FORMAT_VERSION,
        id,
        agentId: this.agentId,
        title: title ?? null,
        titleUpdatedAt: now,
        status: "active",
        statusUpdatedAt: now,
        source: source === "triggered" ? "triggered" : "manual",
        createdAt: now,
        updatedAt: now,
        parentSessionId: null,
        forkSeq: null,
      };
      await this.persistMetaUnlocked(id, record);
      this.sessions.set(id, record);
      lruSet(this.sessionCache, id, { chunks: [], lastSeq: -1 }, this.maxCachedSessions);
      this.emitSessionChange(id, "created");
      return id;
    });
  }

  async getSession(id: string): Promise<SessionInfo | null> {
    await this.ensureMetaLoaded();
    const row = this.sessions.get(id);
    return row ? this.toSessionInfo(row) : null;
  }

  async listSessions(): Promise<SessionInfo[]> {
    await this.ensureMetaLoaded();
    return this.activeSessionsSorted().map((row) => this.toSessionInfo(row));
  }

  async listSessionsPage(limit: number, offset: number): Promise<{ items: SessionInfo[]; hasMore: boolean }> {
    await this.ensureMetaLoaded();
    const rows = this.activeSessionsSorted().slice(offset, offset + limit + 1);
    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    return { items: sliced.map((row) => this.toSessionInfo(row)), hasMore };
  }

  async updateSessionTitle(sessionId: string, title: string): Promise<void> {
    await this.ensureMetaLoaded();
    if (!SESSION_ID_RE.test(sessionId)) return;
    await this.enqueueSession(sessionId, async () => {
      this.assertOpen();
      const row = this.sessions.get(sessionId);
      if (!row) return;
      const next: SessionMetaRecord = {
        ...row,
        title,
        titleUpdatedAt: Date.now(),
      };
      await this.persistMetaUnlocked(sessionId, next);
      this.sessions.set(sessionId, next);
      this.emitSessionChange(sessionId, "updated");
    });
  }

  async archiveSession(sessionId: string): Promise<void> {
    await this.ensureMetaLoaded();
    if (!SESSION_ID_RE.test(sessionId)) return;
    await this.enqueueSession(sessionId, async () => {
      this.assertOpen();
      const row = this.sessions.get(sessionId);
      if (!row) return;
      const next: SessionMetaRecord = {
        ...row,
        status: "archived",
        statusUpdatedAt: Date.now(),
      };
      await this.persistMetaUnlocked(sessionId, next);
      this.sessions.set(sessionId, next);
      this.sessionCache.delete(sessionId);
      this.metaPersistedAt.delete(sessionId);
      this.dirtyMetaVersions.delete(sessionId);
      this.emitSessionChange(sessionId, "deleted");
    });
  }

  async appendEvents(
    sessionId: string,
    events: ReadonlyArray<SessionEvent>,
    schemaVersion: number,
  ): Promise<void> {
    this.assertOpen();
    if (events.length === 0) return;
    assertValidSessionId(sessionId);
    await this.ensureMetaLoaded();
    await this.enqueueSession(sessionId, async () => {
      this.assertOpen();
      const currentMax = await this.maxSeqUnlocked(sessionId);
      const expectedFirstSeq = currentMax === null ? 0 : currentMax + 1;
      if (events[0].seq !== expectedFirstSeq) {
        throw new ConflictError(`Event seq must continue at ${expectedFirstSeq} for session ${sessionId}`);
      }
      for (const [index, event] of events.entries()) {
        if (event.seq !== expectedFirstSeq + index) {
          throw new Error(`Event batch contains a seq gap for session ${sessionId}`);
        }
      }

      const payload = `${events.map((event) => serializeSessionEventLine(event, schemaVersion)).join("\n")}\n`;
      const payloadBytes = utf8Bytes(payload);
      const dir = this.sessionDir(sessionId);
      await this.fsPort.mkdirp(dir);

      const chunks = await this.listChunksUnlocked(sessionId);
      try {
        if (chunks.length === 0) {
          const relPath = join(dir, formatSessionChunkName(events[0].seq));
          const created = await this.fsPort.writeFileIfMissing(relPath, payload);
          if (!created) {
            throw new ConflictError(`Concurrent chunk creation conflict on ${relPath}`);
          }
          chunks.push({ startSeq: events[0].seq, relPath, bytes: payloadBytes });
        } else {
          const last = chunks[chunks.length - 1];
          if (last.bytes >= this.maxChunkBytes) {
            const relPath = join(dir, formatSessionChunkName(events[0].seq));
            const created = await this.fsPort.writeFileIfMissing(relPath, payload);
            if (!created) {
              throw new ConflictError(`Concurrent chunk creation conflict on ${relPath}`);
            }
            chunks.push({ startSeq: events[0].seq, relPath, bytes: payloadBytes });
          } else {
            await this.fsPort.appendFile(last.relPath, payload, { expectedSize: last.bytes });
            last.bytes += payloadBytes;
          }
        }
      } catch (err) {
        this.sessionCache.delete(sessionId);
        throw err;
      }
      this.setCachedLastSeq(sessionId, events[events.length - 1].seq);

      const session = this.sessions.get(sessionId);
      if (session) {
        const now = Date.now();
        const next: SessionMetaRecord = { ...session, updatedAt: now };
        const lastPersisted = lruGet(this.metaPersistedAt, sessionId);
        this.sessions.set(sessionId, next);
        if (
          this.metaFlushIntervalMs <= 0 ||
          lastPersisted === undefined ||
          now - lastPersisted >= this.metaFlushIntervalMs
        ) {
          try {
            await this.persistMetaUnlocked(sessionId, next);
          } catch (err) {
            this.logger.warn({ err, sessionId }, "failed to persist session updatedAt after event append");
            this.dirtyMetaVersions.set(sessionId, (this.dirtyMetaVersions.get(sessionId) ?? 0) + 1);
            this.scheduleMetaFlush();
          }
        } else {
          this.dirtyMetaVersions.set(sessionId, (this.dirtyMetaVersions.get(sessionId) ?? 0) + 1);
          this.scheduleMetaFlush();
        }
      }
      this.logger.debug({ sessionId, count: events.length }, "events appended");
    });
  }

  async readEvents(sessionId: string): Promise<SessionEvent[]> {
    this.assertOpen();
    if (!SESSION_ID_RE.test(sessionId)) return [];
    return this.enqueueSession(sessionId, async () => {
      this.assertOpen();
      return this.readAllEventsUnlocked(sessionId);
    });
  }

  async readEventsAfter(sessionId: string, sinceSeq: number, limit: number): Promise<SessionEvent[]> {
    this.assertOpen();
    if (limit <= 0 || !SESSION_ID_RE.test(sessionId)) return [];
    return this.enqueueSession(sessionId, async () => {
      this.assertOpen();
      const chunks = await this.listChunksUnlocked(sessionId);
      if (chunks.length === 0) return [];
      if (this.hasDuplicateChunkStartSeq(chunks)) {
        const all = await this.readAllEventsUnlocked(sessionId);
        return all.filter((event) => event.seq > sinceSeq).slice(0, limit);
      }

      let startIdx = 0;
      let lo = 0;
      let hi = chunks.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (chunks[mid].startSeq <= sinceSeq) {
          startIdx = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }

      const collected: SessionEvent[] = [];
      let prevSeq = -1;
      for (let i = startIdx; i < chunks.length && collected.length < limit; i += 1) {
        const chunkEvents = await this.readChunkUnlocked(sessionId, chunks[i], i === chunks.length - 1);
        if (
          hasNonMonotonicSeq(chunkEvents, prevSeq) ||
          (chunkEvents.length > 0 && chunkEvents[0].seq < chunks[i].startSeq)
        ) {
          const all = await this.readAllEventsUnlocked(sessionId);
          return all.filter((event) => event.seq > sinceSeq).slice(0, limit);
        }
        if (chunkEvents.length > 0) {
          prevSeq = chunkEvents[chunkEvents.length - 1].seq;
        }
        for (const event of chunkEvents) {
          if (event.seq > sinceSeq) {
            collected.push(event);
            if (collected.length >= limit) break;
          }
        }
      }
      return collected;
    });
  }

  async readEventCount(sessionId: string): Promise<number> {
    const last = await this.maxSeq(sessionId);
    return last === null ? 0 : last + 1;
  }

  async maxSeq(sessionId: string): Promise<number | null> {
    this.assertOpen();
    if (!SESSION_ID_RE.test(sessionId)) return null;
    return this.enqueueSession(sessionId, async () => {
      this.assertOpen();
      return this.maxSeqUnlocked(sessionId);
    });
  }

  async searchMessages(query: string, prefetchLimit: number): Promise<MessageSearchHit[]> {
    this.assertOpen();
    const trimmed = query.trim();
    if (!trimmed || prefetchLimit <= 0) return [];
    await this.ensureMetaLoaded();

    const active = this.activeSessionsSorted();
    if (active.length === 0) return [];

    const allHits: MessageSearchHit[] = [];
    let cursor = 0;

    const worker = async (): Promise<void> => {
      while (cursor < active.length) {
        this.assertOpen();
        const session = active[cursor++];
        let events: SessionEvent[];
        try {
          events = await this.readEvents(session.id);
        } catch (err) {
          if (err instanceof StoreClosedError) throw err;
          this.logger.warn(
            { err, sessionId: session.id },
            "skipping unreadable session during message search",
          );
          continue;
        }
        if (events.length === 0) continue;

        const sessionHits: MessageSearchHit[] = [];
        const abandonedControlEvents: SessionEvent[] = [];
        for (const event of events) {
          if (event.type === "turn/retried" || event.type === "turn/withdrawn") {
            abandonedControlEvents.push(event);
            continue;
          }
          if (event.type !== "user/message" && event.type !== "assistant/message") continue;
          const match = matchMessageData(trimmed, JSON.stringify(event.data));
          if (!match) continue;
          sessionHits.push({
            sessionId: session.id,
            ...(session.title != null ? { sessionTitle: session.title } : {}),
            seq: event.seq,
            role: match.role,
            snippet: match.snippet,
            time: event.time,
          });
        }
        if (sessionHits.length === 0) continue;
        const abandoned =
          abandonedControlEvents.length > 0 ? collectAbandonedSeqs(abandonedControlEvents) : null;
        for (const hit of sessionHits) {
          if (!abandoned?.has(hit.seq)) {
            allHits.push(hit);
          }
        }
      }
    };

    const workers = Array.from({ length: Math.min(SEARCH_CONCURRENCY, active.length) }, () => worker());
    await Promise.all(workers);

    allHits.sort((a, b) => (b.time - a.time) || (b.seq - a.seq));
    return allHits.slice(0, prefetchLimit);
  }
}
