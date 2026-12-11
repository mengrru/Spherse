import fs from "node:fs/promises";
import { parseFrontmatter, stringifyFrontmatter } from "../utils/frontmatter.js";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Logger } from "../logger.js";
import { EVENT_SCHEMA_VERSION, type SessionEvent } from "../services/sessions/events.js";
import {
  formatSessionChunkName,
  serializeSessionEventLine,
  SESSION_CHUNK_MAX_BYTES,
  SESSION_ID_RE,
  SESSION_META_FILE,
  SESSION_META_FORMAT_VERSION,
  SESSIONS_DIR,
  type SessionMetaRecord,
} from "../store/jsonl-session-store.js";
import { MEMORY_OP_VERSION } from "../store/jsonl-memory-store.js";
import { ENTRIES_FILE, MEMORY_DIR } from "../store/memory-port.js";
import { PROJECT_META_DIR } from "../types.js";
import { uuid } from "../utils/random.js";
import { resolveOsPath } from "./os-path.js";

const LEGACY_SESSIONS_DB = "sessions.db";
const LEGACY_MEMORY_DB = "memory.db";
const SESSIONS_MIGRATING_DIR = "sessions.migrating";
const ENTRIES_MIGRATING_FILE = "entries.jsonl.migrating";
const CURRENT_MESSAGE_CONTENT_VERSION = 1;

const KNOWN_MESSAGE_ROLES = new Set([
  "user",
  "assistant",
  "toolResult",
  "bashExecution",
  "custom",
  "branchSummary",
  "compactionSummary",
]);

const textEncoder = new TextEncoder();

interface SqliteStatementLike {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
}

interface SqliteDatabaseLike {
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

type DatabaseSyncConstructor = new (
  location: string,
  options?: { readOnly?: boolean },
) => SqliteDatabaseLike;

interface RawSessionRow {
  id: unknown;
  agent_id?: unknown;
  title?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
  status?: unknown;
  source?: unknown;
  parent_session_id?: unknown;
  fork_seq?: unknown;
  migrated_at?: unknown;
}

interface RawEventRow {
  seq: unknown;
  type: unknown;
  data: unknown;
  time: unknown;
  schema_version?: unknown;
}

interface RawLegacyMessageRow {
  id: unknown;
  content: unknown;
  message_content_schema_version?: unknown;
}

interface RawLegacyCompactionRow {
  anchor_message_id: unknown;
  digest_content: unknown;
  created_at: unknown;
}

interface RawMemoryRow {
  id: unknown;
  content: unknown;
  tags?: unknown;
  kind?: unknown;
  source?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
}

interface MigratedEventRecord {
  event: SessionEvent;
  schemaVersion: number;
}

interface AgentMigrationTarget {
  slug: string;
  relAgentDir: string;
  needsSessions: boolean;
  needsMemory: boolean;
}

async function pathExists(osPath: string): Promise<boolean> {
  try {
    await fs.access(osPath);
    return true;
  } catch {
    return false;
  }
}

async function isReadableFile(osPath: string): Promise<boolean> {
  try {
    await fs.access(osPath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function isReadOnlySqliteError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: string; errcode?: number }).code;
  return (
    code === "EACCES" ||
    code === "EPERM" ||
    code === "EROFS" ||
    (code === "ERR_SQLITE_ERROR" &&
      /readonly|read-only|attempt to write|unable to open database file/i.test(err.message)) ||
    /SQLITE_READONLY|SQLITE_CANTOPEN|readonly database|attempt to write a readonly|unable to open database file/i.test(
      err.message,
    )
  );
}

async function openAndProbeSqlite(
  DatabaseSync: DatabaseSyncConstructor,
  dbPath: string,
): Promise<{ db: SqliteDatabaseLike; tables: Set<string> }> {
  let db: SqliteDatabaseLike | null = null;
  try {
    db = new DatabaseSync(dbPath);
    const tables = listTables(db);
    return { db, tables };
  } catch (err) {
    if (db) {
      try {
        db.close();
      } catch {
        void 0;
      }
      db = null;
    }
    if (isReadOnlySqliteError(err) && (await isReadableFile(dbPath))) {
      const roDb = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const tables = listTables(roDb);
        return { db: roDb, tables };
      } catch (roErr) {
        try {
          roDb.close();
        } catch {
          void 0;
        }
        throw roErr;
      }
    }
    throw err;
  }
}

function listTables(db: SqliteDatabaseLike): Set<string> {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all() as Array<{ name?: unknown }>;
  const names = new Set<string>();
  for (const row of rows) {
    if (typeof row.name === "string") names.add(row.name);
  }
  return names;
}

function isAgentMessage(value: unknown): value is AgentMessage {
  if (typeof value !== "object" || value === null) return false;
  const role = (value as { role?: unknown }).role;
  return typeof role === "string" && KNOWN_MESSAGE_ROLES.has(role);
}

function parseAgentMessageContent(
  content: string,
  rowId: number,
  schemaVersion: number,
): AgentMessage {
  if (schemaVersion > CURRENT_MESSAGE_CONTENT_VERSION) {
    throw new Error(
      `Cannot read message with schema_version=${schemaVersion}; current code supports up to ${CURRENT_MESSAGE_CONTENT_VERSION}. Please upgrade the app.`,
    );
  }
  const parsed: unknown = JSON.parse(content);
  if (!isAgentMessage(parsed)) {
    throw new Error(
      `Corrupt message at messages.id=${rowId} (schema_version=${schemaVersion})`,
    );
  }
  return parsed;
}

function repairLegacyMessages(
  messages: AgentMessage[],
  activeStartIndex: number,
): AgentMessage[] {
  const answered = new Set<string>();
  let lastAssistant: { toolCalls: Array<{ id: string; name: string }> } | null = null;
  for (const message of messages.slice(activeStartIndex)) {
    if (message.role === "toolResult") {
      answered.add(message.toolCallId);
    } else if (message.role === "assistant") {
      const toolCalls = message.content
        .filter((block) => block.type === "toolCall")
        .map((block) => ({ id: block.id, name: block.name }));
      if (toolCalls.length > 0) lastAssistant = { toolCalls };
    }
  }
  if (!lastAssistant) return messages;

  const now = Date.now();
  const repairs = lastAssistant.toolCalls
    .filter((call) => !answered.has(call.id))
    .map(
      (call): AgentMessage =>
        ({
          role: "toolResult",
          toolCallId: call.id,
          toolName: call.name,
          content: [
            { type: "text", text: "The tool call was interrupted and did not execute." },
          ],
          isError: true,
          timestamp: now,
        }) as AgentMessage,
    );
  return repairs.length > 0 ? [...messages, ...repairs] : messages;
}

function messageEventOf(message: AgentMessage, seq: number, time: number): SessionEvent {
  const role = (message as { role?: string }).role;
  if (role === "assistant") {
    return { type: "assistant/message", seq, time, data: { message: message as never } };
  }
  if (role === "toolResult") {
    return { type: "tool/result", seq, time, data: { message: message as never } };
  }
  return { type: "user/message", seq, time, data: { message } };
}

function planLegacyMigrationFromRows(
  rows: ReadonlyArray<{ id: number; message: AgentMessage }>,
  latestCompaction: { anchorMessageId: number; digestContent: string; createdAt: number } | null,
): MigratedEventRecord[] {
  const anchorIndex = latestCompaction
    ? rows.findIndex((row) => row.id === latestCompaction.anchorMessageId)
    : -1;
  const messages = repairLegacyMessages(
    rows.map((row) => row.message),
    anchorIndex + 1,
  );

  const records: MigratedEventRecord[] = [];
  let seq = 0;
  for (const message of messages) {
    const time = typeof message.timestamp === "number" ? message.timestamp : Date.now();
    records.push({
      event: messageEventOf(message, seq++, time),
      schemaVersion: EVENT_SCHEMA_VERSION,
    });
  }
  if (latestCompaction && anchorIndex >= 0) {
    records.push({
      event: {
        type: "compaction/applied",
        seq: seq++,
        time: latestCompaction.createdAt,
        data: {
          anchorSeq: anchorIndex,
          digestContent: latestCompaction.digestContent,
          excludedSeqs: [],
        },
      },
      schemaVersion: EVENT_SCHEMA_VERSION,
    });
  }
  return records;
}

async function resolveAndAlignAgentId(
  projectRoot: string,
  relAgentDir: string,
  sessionRows: readonly RawSessionRow[],
): Promise<string> {
  const profileOsPath = resolveOsPath(projectRoot, `${relAgentDir}/profile.md`);
  const fallbackFromDb = sessionRows.find(
    (row) => typeof row.agent_id === "string" && row.agent_id.trim().length > 0,
  )?.agent_id as string | undefined;

  let rawProfile: string | null = null;
  try {
    rawProfile = await fs.readFile(profileOsPath, "utf-8");
  } catch {
    return fallbackFromDb?.trim() || uuid();
  }

  const parsed = parseFrontmatter(rawProfile);
  if (typeof parsed.data.id === "string" && parsed.data.id.trim().length > 0) {
    return parsed.data.id.trim();
  }

  const assignedId = fallbackFromDb?.trim() || uuid();
  parsed.data.id = assignedId;
  await fs.writeFile(profileOsPath, stringifyFrontmatter(parsed.content, parsed.data), "utf-8");
  return assignedId;
}

async function writeSessionChunks(
  projectRoot: string,
  relSessionDir: string,
  records: readonly MigratedEventRecord[],
): Promise<void> {
  if (records.length === 0) return;

  let chunkStartSeq = records[0].event.seq;
  let chunkLines: string[] = [];
  let chunkBytes = 0;

  const flushChunk = async (): Promise<void> => {
    if (chunkLines.length === 0) return;
    const chunkPath = resolveOsPath(
      projectRoot,
      `${relSessionDir}/${formatSessionChunkName(chunkStartSeq)}`,
    );
    await fs.writeFile(chunkPath, chunkLines.join(""), "utf-8");
    chunkLines = [];
    chunkBytes = 0;
  };

  for (const record of records) {
    const line = `${serializeSessionEventLine(record.event, record.schemaVersion)}\n`;
    const lineBytes = textEncoder.encode(line).byteLength;
    if (chunkBytes > 0 && chunkBytes + lineBytes > SESSION_CHUNK_MAX_BYTES) {
      await flushChunk();
      chunkStartSeq = record.event.seq;
    }
    chunkLines.push(line);
    chunkBytes += lineBytes;
  }
  await flushChunk();
}

async function migrateAgentSessions(
  DatabaseSync: DatabaseSyncConstructor,
  projectRoot: string,
  relAgentDir: string,
  logger: Logger,
): Promise<void> {
  const dbPath = resolveOsPath(projectRoot, `${relAgentDir}/${LEGACY_SESSIONS_DB}`);
  const sessionsDir = resolveOsPath(projectRoot, `${relAgentDir}/${SESSIONS_DIR}`);
  const migratingDir = resolveOsPath(projectRoot, `${relAgentDir}/${SESSIONS_MIGRATING_DIR}`);

  await fs.rm(migratingDir, { recursive: true, force: true });

  let db: SqliteDatabaseLike | null = null;
  try {
    const opened = await openAndProbeSqlite(DatabaseSync, dbPath);
    db = opened.db;
    const { tables } = opened;
    await fs.mkdir(migratingDir, { recursive: true });

    if (!tables.has("sessions")) {
      db.close();
      db = null;
      await fs.rename(migratingDir, sessionsDir);
      logger.info({ relAgentDir, sessionCount: 0 }, "migrated legacy sessions.db to jsonl");
      return;
    }

    const sessionRows = db.prepare("SELECT * FROM sessions").all() as RawSessionRow[];
    const agentId = await resolveAndAlignAgentId(projectRoot, relAgentDir, sessionRows);

    const selectEvents = tables.has("events")
      ? db.prepare("SELECT * FROM events WHERE session_id = ? ORDER BY seq ASC")
      : null;
    const selectLegacyMessages = tables.has("messages")
      ? db.prepare("SELECT * FROM messages WHERE session_id = ? ORDER BY id ASC")
      : null;
    const selectLatestCompaction = tables.has("compactions")
      ? db.prepare("SELECT * FROM compactions WHERE session_id = ? ORDER BY id DESC LIMIT 1")
      : null;

    for (const row of sessionRows) {
      if (typeof row.id !== "string" || !SESSION_ID_RE.test(row.id)) {
        throw new Error(`Invalid session id in legacy sessions.db: ${String(row.id)}`);
      }
      const sessionId = row.id;
      const createdAt = typeof row.created_at === "number" ? row.created_at : Date.now();
      const updatedAt = typeof row.updated_at === "number" ? row.updated_at : createdAt;
      const status = row.status === "archived" ? "archived" : "active";
      const source = row.source === "triggered" ? "triggered" : "manual";
      const title = typeof row.title === "string" ? row.title : null;
      const parentSessionId =
        typeof row.parent_session_id === "string" ? row.parent_session_id : null;
      const forkSeq = typeof row.fork_seq === "number" ? row.fork_seq : null;
      const migratedAt = row.migrated_at ?? null;

      let records: MigratedEventRecord[] = [];
      if (selectEvents) {
        const rawEvents = selectEvents.all(sessionId) as RawEventRow[];
        records = rawEvents.map((ev) => {
          if (
            typeof ev.seq !== "number" ||
            typeof ev.type !== "string" ||
            typeof ev.data !== "string" ||
            typeof ev.time !== "number"
          ) {
            throw new Error(`Corrupt event row in sessions.db for session "${sessionId}"`);
          }
          const schemaVersion =
            typeof ev.schema_version === "number" ? ev.schema_version : EVENT_SCHEMA_VERSION;
          return {
            event: {
              seq: ev.seq,
              type: ev.type,
              time: ev.time,
              data: JSON.parse(ev.data),
            } as SessionEvent,
            schemaVersion,
          };
        });
      }

      if (records.length === 0 && migratedAt == null && selectLegacyMessages) {
        const legacyRows = selectLegacyMessages.all(sessionId) as RawLegacyMessageRow[];
        if (legacyRows.length > 0) {
          const parsedMessages = legacyRows.map((msgRow) => {
            if (typeof msgRow.id !== "number" || typeof msgRow.content !== "string") {
              throw new Error(`Corrupt legacy message row in sessions.db for session "${sessionId}"`);
            }
            const msgVersion =
              typeof msgRow.message_content_schema_version === "number"
                ? msgRow.message_content_schema_version
                : CURRENT_MESSAGE_CONTENT_VERSION;
            return {
              id: msgRow.id,
              message: parseAgentMessageContent(msgRow.content, msgRow.id, msgVersion),
            };
          });

          let latestCompaction: {
            anchorMessageId: number;
            digestContent: string;
            createdAt: number;
          } | null = null;
          if (selectLatestCompaction) {
            const compRow = selectLatestCompaction.get(sessionId) as
              | RawLegacyCompactionRow
              | undefined;
            if (
              compRow &&
              typeof compRow.anchor_message_id === "number" &&
              typeof compRow.digest_content === "string" &&
              typeof compRow.created_at === "number"
            ) {
              latestCompaction = {
                anchorMessageId: compRow.anchor_message_id,
                digestContent: compRow.digest_content,
                createdAt: compRow.created_at,
              };
            }
          }
          records = planLegacyMigrationFromRows(parsedMessages, latestCompaction);
        }
      }

      for (let i = 0; i < records.length; i += 1) {
        if (records[i].event.seq !== i) {
          throw new Error(
            `Corrupt event log for session "${sessionId}": expected seq ${i}, got ${records[i].event.seq}`,
          );
        }
      }

      const relSessionDir = `${relAgentDir}/${SESSIONS_MIGRATING_DIR}/${sessionId}`;
      await fs.mkdir(resolveOsPath(projectRoot, relSessionDir), { recursive: true });

      const meta: SessionMetaRecord = {
        formatVersion: SESSION_META_FORMAT_VERSION,
        id: sessionId,
        agentId,
        title,
        titleUpdatedAt: updatedAt,
        status,
        statusUpdatedAt: updatedAt,
        source,
        createdAt,
        updatedAt,
        parentSessionId,
        forkSeq,
      };
      await fs.writeFile(
        resolveOsPath(projectRoot, `${relSessionDir}/${SESSION_META_FILE}`),
        `${JSON.stringify(meta, null, 2)}\n`,
        "utf-8",
      );
      await writeSessionChunks(projectRoot, relSessionDir, records);
    }

    db.close();
    db = null;
    await fs.rename(migratingDir, sessionsDir);
    logger.info(
      { relAgentDir, sessionCount: sessionRows.length },
      "migrated legacy sessions.db to jsonl",
    );
  } catch (err) {
    if (db) {
      try {
        db.close();
      } catch {
        void 0;
      }
    }
    await fs.rm(migratingDir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
}

function parseLegacyMemoryTags(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.trim().length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((t): t is string => typeof t === "string" && t.length > 0);
  } catch {
    return [];
  }
}

async function isolateCorruptMemoryDb(
  projectRoot: string,
  relAgentDir: string,
  dbPath: string,
  logger: Logger,
  err: unknown,
): Promise<void> {
  const backupPath = resolveOsPath(
    projectRoot,
    `${relAgentDir}/${MEMORY_DIR}/${LEGACY_MEMORY_DB}.corrupt-${Date.now()}`,
  );
  await fs.rename(dbPath, backupPath).catch(() => undefined);
  await fs.rm(`${dbPath}-wal`, { force: true }).catch(() => undefined);
  await fs.rm(`${dbPath}-shm`, { force: true }).catch(() => undefined);
  logger.warn(
    { err, relAgentDir, backupPath },
    "corrupt legacy memory.db isolated; initialized empty entries.jsonl",
  );
}

async function migrateAgentMemory(
  DatabaseSync: DatabaseSyncConstructor,
  projectRoot: string,
  relAgentDir: string,
  logger: Logger,
): Promise<void> {
  const relMemoryDir = `${relAgentDir}/${MEMORY_DIR}`;
  const dbPath = resolveOsPath(projectRoot, `${relMemoryDir}/${LEGACY_MEMORY_DB}`);
  const entriesPath = resolveOsPath(projectRoot, `${relMemoryDir}/${ENTRIES_FILE}`);
  const migratingPath = resolveOsPath(projectRoot, `${relMemoryDir}/${ENTRIES_MIGRATING_FILE}`);

  await fs.rm(migratingPath, { force: true }).catch(() => undefined);

  let db: SqliteDatabaseLike | null = null;
  let rows: RawMemoryRow[] = [];
  try {
    const opened = await openAndProbeSqlite(DatabaseSync, dbPath);
    db = opened.db;
    const { tables } = opened;
    if (tables.has("entries")) {
      rows = db
        .prepare("SELECT * FROM entries ORDER BY created_at ASC, rowid ASC")
        .all() as RawMemoryRow[];
    }
    db.close();
    db = null;
  } catch (err) {
    if (db) {
      try {
        db.close();
      } catch {
        void 0;
      }
    }
    await isolateCorruptMemoryDb(projectRoot, relAgentDir, dbPath, logger, err);
    await fs.writeFile(migratingPath, "", "utf-8");
    await fs.rename(migratingPath, entriesPath);
    return;
  }

  const lines: string[] = [];
  for (const row of rows) {
    if (typeof row.id !== "string" || typeof row.content !== "string") continue;
    const createdAt = typeof row.created_at === "number" ? row.created_at : Date.now();
    const updatedAt = typeof row.updated_at === "number" ? row.updated_at : createdAt;
    const kind =
      typeof row.kind === "string" && row.kind.trim().length > 0 ? row.kind : "fact";
    const source = typeof row.source === "string" ? row.source : null;
    const tags = parseLegacyMemoryTags(row.tags);
    lines.push(
      JSON.stringify({
        v: MEMORY_OP_VERSION,
        op: "upsert",
        opId: uuid(),
        id: row.id,
        time: updatedAt,
        content: row.content,
        tags,
        kind,
        source,
        createdAt,
        updatedAt,
      }),
    );
  }

  const output = lines.length > 0 ? `${lines.join("\n")}\n` : "";
  await fs.writeFile(migratingPath, output, "utf-8");
  await fs.rename(migratingPath, entriesPath);
  logger.info(
    { relAgentDir, entryCount: lines.length },
    "migrated legacy memory.db to entries.jsonl",
  );
}

async function scanMigrationTargets(projectRoot: string): Promise<AgentMigrationTarget[]> {
  const agentsDir = resolveOsPath(projectRoot, `${PROJECT_META_DIR}/agents`);
  let entries;
  try {
    entries = await fs.readdir(agentsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const targets: AgentMigrationTarget[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const relAgentDir = `${PROJECT_META_DIR}/agents/${entry.name}`;
    const hasSessionsDb = await pathExists(
      resolveOsPath(projectRoot, `${relAgentDir}/${LEGACY_SESSIONS_DB}`),
    );
    const hasSessionsDir = await pathExists(
      resolveOsPath(projectRoot, `${relAgentDir}/${SESSIONS_DIR}`),
    );
    const hasMemoryDb = await pathExists(
      resolveOsPath(projectRoot, `${relAgentDir}/${MEMORY_DIR}/${LEGACY_MEMORY_DB}`),
    );
    const hasEntriesJsonl = await pathExists(
      resolveOsPath(projectRoot, `${relAgentDir}/${MEMORY_DIR}/${ENTRIES_FILE}`),
    );
    const needsSessions = hasSessionsDb && !hasSessionsDir;
    const needsMemory = hasMemoryDb && !hasEntriesJsonl;
    if (needsSessions || needsMemory) {
      targets.push({ slug: entry.name, relAgentDir, needsSessions, needsMemory });
    }
  }
  return targets;
}

export async function migrateProjectSqliteStores(
  projectRoot: string,
  logger: Logger,
): Promise<void> {
  const targets = await scanMigrationTargets(projectRoot);
  if (targets.length === 0) return;

  const sqlite = (await import("node:sqlite")) as unknown as {
    DatabaseSync: DatabaseSyncConstructor;
  };
  const { DatabaseSync } = sqlite;

  for (const target of targets) {
    if (target.needsSessions) {
      await migrateAgentSessions(DatabaseSync, projectRoot, target.relAgentDir, logger);
    }
    if (target.needsMemory) {
      await migrateAgentMemory(DatabaseSync, projectRoot, target.relAgentDir, logger);
    }
  }
}
