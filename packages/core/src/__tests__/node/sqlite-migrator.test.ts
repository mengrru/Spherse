import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentHost } from "../../host/create-agent-host.js";
import { createProject } from "../../node/create-project.js";
import { NodeFsPort } from "../../node/node-fs-port.js";
import { migrateProjectSqliteStores } from "../../node/sqlite-migrator.js";
import { JsonlMemoryStore } from "../../store/jsonl-memory-store.js";
import { JsonlSessionStore } from "../../store/jsonl-session-store.js";
import { createRecordingLogger, type LogEntry } from "../helpers.js";
import { createSilentLogger, type Logger } from "../../logger.js";
import { memoryService } from "../plugins/memory/memory-helpers.js";

function createMigrationLogger(entries: LogEntry[]): Logger {
  const record =
    (level: string) =>
    (first: unknown, second?: unknown): void => {
      const text = typeof second === "string" ? second : String(first);
      entries.push({ level, text });
    };
  const base = createSilentLogger();
  const logger: Logger = {
    ...base,
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
    debug: record("debug"),
    child: () => logger,
  };
  return logger;
}

function setupAgentDir(projectRoot: string, slug: string, profileContent: string): string {
  const agentDir = path.join(projectRoot, ".spherse", "agents", slug);
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, "profile.md"), profileContent, "utf-8");
  return agentDir;
}

function writeProjectYaml(projectRoot: string): void {
  const metaDir = path.join(projectRoot, ".spherse");
  fs.mkdirSync(metaDir, { recursive: true });
  fs.writeFileSync(
    path.join(metaDir, "project.yaml"),
    "id: legacy-proj\nname: Legacy Project\ncreated: 1700000000000\n",
    "utf-8",
  );
}

describe("migrateProjectSqliteStores", () => {
  let root: string;
  let entries: LogEntry[];

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-sqlite-migrator-"));
    entries = [];
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("is a no-op when there is no .spherse/agents directory or no legacy .db files", async () => {
    await migrateProjectSqliteStores(root, createRecordingLogger(entries));
    expect(entries).toEqual([]);

    setupAgentDir(root, "fresh", "---\nid: agent-1\nname: Fresh\n---\nPrompt.");
    await migrateProjectSqliteStores(root, createRecordingLogger(entries));
    expect(entries).toEqual([]);
  });

  it("migrates empty sessions.db and empty memory.db cleanly", async () => {
    const agentDir = setupAgentDir(root, "empty", "---\nid: agent-empty\nname: Empty\n---\nBody.");
    const sdb = new DatabaseSync(path.join(agentDir, "sessions.db"));
    sdb.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, created_at INTEGER, updated_at INTEGER)");
    sdb.close();

    fs.mkdirSync(path.join(agentDir, "memory"), { recursive: true });
    const mdb = new DatabaseSync(path.join(agentDir, "memory", "memory.db"));
    mdb.exec("CREATE TABLE entries (id TEXT PRIMARY KEY, content TEXT NOT NULL, created_at INTEGER, updated_at INTEGER)");
    mdb.close();

    await migrateProjectSqliteStores(root, createRecordingLogger(entries));

    expect(fs.existsSync(path.join(agentDir, "sessions"))).toBe(true);
    expect(fs.readdirSync(path.join(agentDir, "sessions"))).toEqual([]);
    expect(fs.existsSync(path.join(agentDir, "sessions.db"))).toBe(true);
    expect(fs.readFileSync(path.join(agentDir, "memory", "entries.jsonl"), "utf-8")).toBe("");
    expect(fs.existsSync(path.join(agentDir, "memory", "memory.db"))).toBe(true);
  });

  it("migrates multi-session events with chunk rollover, archived sessions and triggered source", async () => {
    const agentDir = setupAgentDir(root, "multi", "---\nid: agent-m\nname: Multi\n---\nBody.");
    const db = new DatabaseSync(path.join(agentDir, "sessions.db"));
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        title TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        status TEXT DEFAULT 'active',
        source TEXT DEFAULT 'manual',
        parent_session_id TEXT,
        fork_seq INTEGER,
        migrated_at INTEGER
      );
      CREATE TABLE events (
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        time INTEGER NOT NULL,
        schema_version INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (session_id, seq)
      );
    `);

    db.prepare(
      "INSERT INTO sessions (id, agent_id, title, created_at, updated_at, status, source) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run("sess-big", "agent-m", "Big Session", 1000, 2000, "active", "manual");
    db.prepare(
      "INSERT INTO sessions (id, agent_id, title, created_at, updated_at, status, source, parent_session_id, fork_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("sess-arch", "agent-m", "Archived Trigger", 1500, 1800, "archived", "triggered", "sess-big", 1);

    const insertEv = db.prepare(
      "INSERT INTO events (session_id, seq, type, data, time, schema_version) VALUES (?, ?, ?, ?, ?, 1)",
    );
    const bigText = "x".repeat(400_000);
    for (let seq = 0; seq < 4; seq += 1) {
      insertEv.run(
        "sess-big",
        seq,
        "user/message",
        JSON.stringify({ message: { role: "user", content: `${seq}:${bigText}`, timestamp: 1000 + seq } }),
        1000 + seq,
      );
    }
    insertEv.run("sess-arch", 0, "turn/start", JSON.stringify({}), 1600);
    db.close();

    await migrateProjectSqliteStores(root, createRecordingLogger(entries));

    const bigSessionDir = path.join(agentDir, "sessions", "sess-big");
    const chunkFiles = fs.readdirSync(bigSessionDir).filter((f) => f.endsWith(".jsonl")).sort();
    expect(chunkFiles.length).toBeGreaterThan(1);
    expect(chunkFiles[0]).toBe("00000000.jsonl");

    const store = new JsonlSessionStore(new NodeFsPort(root), ".spherse/agents/multi", "agent-m");
    try {
      const listed = await store.listSessions();
      expect(listed.map((s) => s.id)).toEqual(["sess-big"]);
      expect(await store.getSession("sess-arch")).toMatchObject({
        id: "sess-arch",
        status: "archived",
        source: "triggered",
        title: "Archived Trigger",
      });
      const events = await store.readEvents("sess-big");
      expect(events).toHaveLength(4);
      expect(events.map((e) => e.seq)).toEqual([0, 1, 2, 3]);
      expect(await store.readEvents("sess-arch")).toHaveLength(1);
    } finally {
      await store.close();
    }
  });

  it("handles ancient schemas missing events/compactions tables and optional columns, and converts legacy messages", async () => {
    const agentDir = setupAgentDir(root, "ancient", "---\nid: agent-old\nname: Old\n---\nBody.");
    const db = new DatabaseSync(path.join(agentDir, "sessions.db"));
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        title TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp INTEGER NOT NULL
      );
    `);
    db.prepare("INSERT INTO sessions (id, agent_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(
      "legacy-1",
      "agent-old",
      "Old Chat",
      100,
      200,
    );
    const insMsg = db.prepare("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)");
    insMsg.run("legacy-1", "user", JSON.stringify({ role: "user", content: "hi old", timestamp: 110 }), 110);
    insMsg.run(
      "legacy-1",
      "assistant",
      JSON.stringify({
        role: "assistant",
        content: [{ type: "toolCall", id: "tc-orphan", name: "read_file", arguments: {} }],
        timestamp: 120,
      }),
      120,
    );
    db.close();

    await migrateProjectSqliteStores(root, createRecordingLogger(entries));

    const store = new JsonlSessionStore(new NodeFsPort(root), ".spherse/agents/ancient", "agent-old");
    try {
      expect(await store.getSession("legacy-1")).toMatchObject({
        id: "legacy-1",
        status: "active",
        source: "manual",
        title: "Old Chat",
      });
      const events = await store.readEvents("legacy-1");
      expect(events.map((e) => e.type)).toEqual(["user/message", "assistant/message", "tool/result"]);
      expect(events[2].type === "tool/result" && events[2].data.message).toMatchObject({
        role: "toolResult",
        toolCallId: "tc-orphan",
        isError: true,
      });
    } finally {
      await store.close();
    }
  });

  it("converts legacy messages with compactions and respects migrated_at for empty migrated sessions", async () => {
    const agentDir = setupAgentDir(root, "compacted", "---\nid: agent-c\nname: Compacted\n---\nBody.");
    const db = new DatabaseSync(path.join(agentDir, "sessions.db"));
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        title TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        migrated_at INTEGER
      );
      CREATE TABLE events (
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        time INTEGER NOT NULL,
        schema_version INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (session_id, seq)
      );
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        message_content_schema_version INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE compactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        anchor_message_id INTEGER NOT NULL,
        digest_content TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);

    db.prepare(
      "INSERT INTO sessions (id, agent_id, title, created_at, updated_at, migrated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run("unmigrated", "agent-c", "Unmigrated", 100, 200, null);
    db.prepare(
      "INSERT INTO sessions (id, agent_id, title, created_at, updated_at, migrated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run("already-migrated-empty", "agent-c", "Already Migrated", 100, 200, 999);

    const insMsg = db.prepare(
      "INSERT INTO messages (session_id, role, content, timestamp, message_content_schema_version) VALUES (?, ?, ?, ?, 1)",
    );
    insMsg.run("unmigrated", "user", JSON.stringify({ role: "user", content: "q1", timestamp: 101 }), 101);
    const second = insMsg.run(
      "unmigrated",
      "assistant",
      JSON.stringify({ role: "assistant", content: [{ type: "text", text: "a1" }], timestamp: 102 }),
      102,
    );
    insMsg.run("unmigrated", "user", JSON.stringify({ role: "user", content: "q2", timestamp: 103 }), 103);
    db.prepare(
      "INSERT INTO compactions (session_id, anchor_message_id, digest_content, created_at) VALUES (?, ?, ?, ?)",
    ).run("unmigrated", Number(second.lastInsertRowid), "summary of turn 1", 105);

    insMsg.run(
      "already-migrated-empty",
      "user",
      JSON.stringify({ role: "user", content: "should not be re-converted", timestamp: 101 }),
      101,
    );
    db.close();

    await migrateProjectSqliteStores(root, createRecordingLogger(entries));

    const store = new JsonlSessionStore(new NodeFsPort(root), ".spherse/agents/compacted", "agent-c");
    try {
      const migratedEvents = await store.readEvents("unmigrated");
      expect(migratedEvents.map((e) => e.type)).toEqual([
        "user/message",
        "assistant/message",
        "user/message",
        "compaction/applied",
      ]);
      expect(migratedEvents[3]).toMatchObject({
        type: "compaction/applied",
        seq: 3,
        data: { anchorSeq: 1, digestContent: "summary of turn 1", excludedSeqs: [] },
      });
      expect(await store.readEvents("already-migrated-empty")).toEqual([]);
    } finally {
      await store.close();
    }
  });

  it("reads real uncheckpointed -wal transactions when migrating sessions.db", async () => {
    const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-wal-src-"));
    try {
      const srcDbPath = path.join(srcDir, "sessions.db");
      const writer = new DatabaseSync(srcDbPath);
      writer.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
      writer.exec(`
        CREATE TABLE sessions (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, title TEXT, created_at INTEGER, updated_at INTEGER);
        CREATE TABLE events (session_id TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, time INTEGER NOT NULL, schema_version INTEGER DEFAULT 1);
      `);
      const reader = new DatabaseSync(srcDbPath);
      reader.exec("BEGIN TRANSACTION");
      reader.prepare("SELECT count(*) FROM sessions").get();

      writer.prepare("INSERT INTO sessions VALUES ('wal-sess', 'agent-w', 'From WAL', 10, 20)").run();
      writer
        .prepare("INSERT INTO events VALUES ('wal-sess', 0, 'user/message', ?, 15, 1)")
        .run(JSON.stringify({ message: { role: "user", content: "wal-only payload", timestamp: 15 } }));

      const agentDir = setupAgentDir(root, "wal-agent", "---\nid: agent-w\nname: WAL Agent\n---\nBody.");
      expect(fs.existsSync(`${srcDbPath}-wal`)).toBe(true);
      fs.copyFileSync(srcDbPath, path.join(agentDir, "sessions.db"));
      fs.copyFileSync(`${srcDbPath}-wal`, path.join(agentDir, "sessions.db-wal"));
      if (fs.existsSync(`${srcDbPath}-shm`)) {
        fs.copyFileSync(`${srcDbPath}-shm`, path.join(agentDir, "sessions.db-shm"));
      }
      reader.exec("COMMIT");
      reader.close();
      writer.close();

      await migrateProjectSqliteStores(root, createRecordingLogger(entries));

      const store = new JsonlSessionStore(new NodeFsPort(root), ".spherse/agents/wal-agent", "agent-w");
      try {
        expect(await store.getSession("wal-sess")).toMatchObject({ title: "From WAL" });
        const events = await store.readEvents("wal-sess");
        expect(events).toHaveLength(1);
        expect(JSON.stringify(events[0])).toContain("wal-only payload");
      } finally {
        await store.close();
      }
    } finally {
      fs.rmSync(srcDir, { recursive: true, force: true });
    }
  });

  it("aligns missing id in profile.md with sessions.agent_id before AgentsService opens the project", async () => {
    writeProjectYaml(root);
    const agentDir = setupAgentDir(root, "noid", "---\nname: No ID Agent\n---\nPrompt body.");
    const db = new DatabaseSync(path.join(agentDir, "sessions.db"));
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, title TEXT, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE events (session_id TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, time INTEGER NOT NULL, schema_version INTEGER DEFAULT 1);
    `);
    db.prepare("INSERT INTO sessions VALUES ('s-align', 'legacy-agent-uuid', 'Aligned', 10, 20)").run();
    db.prepare("INSERT INTO events VALUES ('s-align', 0, 'user/message', ?, 15, 1)").run(
      JSON.stringify({ message: { role: "user", content: "preserved", timestamp: 15 } }),
    );
    db.close();

    const host = await createAgentHost();
    const handle = await createProject(host.ctx, { projectRoot: root });
    try {
      const profiles = handle.agents.list();
      expect(profiles).toHaveLength(1);
      expect(profiles[0].id).toBe("legacy-agent-uuid");
      const sessions = await handle.sessions.listSessions("legacy-agent-uuid");
      expect(sessions).toHaveLength(1);
      expect(sessions[0]).toMatchObject({ id: "s-align", agentId: "legacy-agent-uuid", title: "Aligned" });
      expect(await handle.sessions.getSessionHistory("legacy-agent-uuid", "s-align")).toHaveLength(1);
      expect(fs.readFileSync(path.join(agentDir, "profile.md"), "utf-8")).toContain("id: legacy-agent-uuid");
    } finally {
      await handle.fiber.dispose();
      await host.dispose();
    }
  });

  it("recovers idempotently from stale .migrating leftovers and does not repeat migration on second run", async () => {
    const agentDir = setupAgentDir(root, "recover", "---\nid: agent-r\nname: Recover\n---\nBody.");
    fs.mkdirSync(path.join(agentDir, "sessions.migrating", "junk"), { recursive: true });
    fs.writeFileSync(path.join(agentDir, "sessions.migrating", "junk", "meta.json"), "garbage");

    const db = new DatabaseSync(path.join(agentDir, "sessions.db"));
    db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, title TEXT, created_at INTEGER, updated_at INTEGER)");
    db.prepare("INSERT INTO sessions VALUES ('s-good', 'agent-r', 'Good', 10, 20)").run();
    db.close();

    fs.mkdirSync(path.join(agentDir, "memory"), { recursive: true });
    fs.writeFileSync(path.join(agentDir, "memory", "entries.jsonl.migrating"), "stale");
    const mdb = new DatabaseSync(path.join(agentDir, "memory", "memory.db"));
    mdb.exec(
      "CREATE TABLE entries (id TEXT PRIMARY KEY, content TEXT NOT NULL, tags TEXT, kind TEXT, source TEXT, created_at INTEGER, updated_at INTEGER)",
    );
    mdb
      .prepare("INSERT INTO entries VALUES ('m1', 'remembered fact', '[\"pref\"]', 'fact', NULL, 100, 200)")
      .run();
    mdb.close();

    await migrateProjectSqliteStores(root, createRecordingLogger(entries));

    expect(fs.existsSync(path.join(agentDir, "sessions.migrating"))).toBe(false);
    expect(fs.existsSync(path.join(agentDir, "sessions", "junk"))).toBe(false);
    expect(fs.existsSync(path.join(agentDir, "sessions", "s-good", "meta.json"))).toBe(true);
    expect(fs.existsSync(path.join(agentDir, "memory", "entries.jsonl.migrating"))).toBe(false);

    const memStore = new JsonlMemoryStore(new NodeFsPort(root), ".spherse/agents/recover");
    try {
      expect(await memStore.list()).toEqual([
        {
          id: "m1",
          content: "remembered fact",
          tags: ["pref"],
          kind: "fact",
          createdAt: 100,
          updatedAt: 200,
        },
      ]);
    } finally {
      await memStore.close();
    }

    const secondLogs: LogEntry[] = [];
    await migrateProjectSqliteStores(root, createRecordingLogger(secondLogs));
    expect(secondLogs).toEqual([]);
  });

  it("fails fast on corrupt sessions.db and cleans up sessions.migrating without creating sessions/", async () => {
    const agentDir = setupAgentDir(root, "bad-sess", "---\nid: agent-b\nname: Bad\n---\nBody.");
    fs.writeFileSync(path.join(agentDir, "sessions.db"), "definitely not a sqlite database");

    await expect(migrateProjectSqliteStores(root, createRecordingLogger(entries))).rejects.toThrow();

    expect(fs.existsSync(path.join(agentDir, "sessions"))).toBe(false);
    expect(fs.existsSync(path.join(agentDir, "sessions.migrating"))).toBe(false);
    expect(fs.existsSync(path.join(agentDir, "sessions.db"))).toBe(true);
  });

  it("isolates corrupt memory.db with warning and creates empty entries.jsonl", async () => {
    const agentDir = setupAgentDir(root, "bad-mem", "---\nid: agent-bm\nname: BadMem\n---\nBody.");
    const memDir = path.join(agentDir, "memory");
    fs.mkdirSync(memDir, { recursive: true });
    fs.writeFileSync(path.join(memDir, "memory.db"), "not sqlite");
    fs.writeFileSync(path.join(memDir, "memory.db-wal"), "stale wal");
    fs.writeFileSync(path.join(memDir, "memory.db-shm"), "stale shm");

    await migrateProjectSqliteStores(root, createMigrationLogger(entries));

    expect(fs.existsSync(path.join(memDir, "memory.db"))).toBe(false);
    expect(fs.existsSync(path.join(memDir, "memory.db-wal"))).toBe(false);
    expect(fs.existsSync(path.join(memDir, "memory.db-shm"))).toBe(false);
    expect(fs.readdirSync(memDir).some((f) => f.startsWith("memory.db.corrupt-"))).toBe(true);
    expect(fs.readFileSync(path.join(memDir, "entries.jsonl"), "utf-8")).toBe("");
    expect(entries.some((e) => e.level === "warn" && e.text.includes("corrupt legacy memory.db"))).toBe(true);
  });

  it("end-to-end createProject migrates both sessions.db and memory.db transparently", async () => {
    writeProjectYaml(root);
    const agentDir = setupAgentDir(
      root,
      "writer",
      "---\nid: writer-1\nname: Writer\nmemory:\n  enabled: true\n---\nWrite well.",
    );
    const sdb = new DatabaseSync(path.join(agentDir, "sessions.db"));
    sdb.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, title TEXT, created_at INTEGER, updated_at INTEGER, status TEXT, source TEXT);
      CREATE TABLE events (session_id TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, time INTEGER NOT NULL, schema_version INTEGER DEFAULT 1);
    `);
    sdb.prepare("INSERT INTO sessions VALUES ('s-e2e', 'writer-1', 'Novel Ch1', 100, 200, 'active', 'manual')").run();
    sdb.prepare("INSERT INTO events VALUES ('s-e2e', 0, 'user/message', ?, 150, 1)").run(
      JSON.stringify({ message: { role: "user", content: "start chapter 1", timestamp: 150 } }),
    );
    sdb.close();

    fs.mkdirSync(path.join(agentDir, "memory"), { recursive: true });
    const mdb = new DatabaseSync(path.join(agentDir, "memory", "memory.db"));
    mdb.exec(
      "CREATE TABLE entries (id TEXT PRIMARY KEY, content TEXT NOT NULL, tags TEXT, kind TEXT, source TEXT, created_at INTEGER, updated_at INTEGER)",
    );
    mdb.prepare("INSERT INTO entries VALUES ('mem-e2e', 'protagonist is Alice', '[\"char\"]', 'fact', NULL, 100, 150)").run();
    mdb.close();

    const host = await createAgentHost();
    const handle = await createProject(host.ctx, { projectRoot: root });
    try {
      const sessions = await handle.sessions.listSessions("writer-1");
      expect(sessions).toHaveLength(1);
      expect(sessions[0]).toMatchObject({ id: "s-e2e", title: "Novel Ch1" });
      expect(await handle.sessions.getSessionHistory("writer-1", "s-e2e")).toEqual([
        expect.objectContaining({ role: "user", content: "start chapter 1" }),
      ]);
      const memEntries = await memoryService(handle).listEntries("writer-1");
      expect(memEntries).toEqual([
        expect.objectContaining({ id: "mem-e2e", content: "protagonist is Alice", tags: ["char"] }),
      ]);
    } finally {
      await handle.fiber.dispose();
      await host.dispose();
    }
  });

  it("migrates a read-only (0444) sessions.db via readOnly fallback", async () => {
    const agentDir = setupAgentDir(root, "ro-agent", "---\nid: agent-ro\nname: ReadOnly\n---\nBody.");
    const dbPath = path.join(agentDir, "sessions.db");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, title TEXT, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE events (session_id TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, time INTEGER NOT NULL, schema_version INTEGER DEFAULT 1);
    `);
    db.prepare("INSERT INTO sessions VALUES ('s-ro', 'agent-ro', 'ReadOnly Session', 10, 20)").run();
    db.prepare("INSERT INTO events VALUES ('s-ro', 0, 'user/message', ?, 15, 1)").run(
      JSON.stringify({ message: { role: "user", content: "from readonly db", timestamp: 15 } }),
    );
    db.close();

    fs.chmodSync(dbPath, 0o444);
    try {
      await migrateProjectSqliteStores(root, createRecordingLogger(entries));
      const store = new JsonlSessionStore(new NodeFsPort(root), ".spherse/agents/ro-agent", "agent-ro");
      try {
        expect(await store.getSession("s-ro")).toMatchObject({ title: "ReadOnly Session" });
        const events = await store.readEvents("s-ro");
        expect(events).toHaveLength(1);
        expect(JSON.stringify(events[0])).toContain("from readonly db");
      } finally {
        await store.close();
      }
    } finally {
      fs.chmodSync(dbPath, 0o644);
    }
  });
});
