import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import { createSilentLogger } from "../../logger.js";
import { createNodeStorage } from "../../node/platform-storage.js";
import { FileWriteMutex } from "../../utils/file-write-mutex.js";
import { EVENT_SCHEMA_VERSION, type SessionEvent } from "../../services/sessions/events.js";

describe("createNodeStorage", () => {
  let projectRoot: string;
  let agentDir: string;
  const logger = { ...createSilentLogger(), info: vi.fn(), debug: vi.fn() };

  beforeEach(() => {
    logger.info.mockReset();
    logger.debug.mockReset();
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "node-storage-"));
    agentDir = path.join(projectRoot, ".spherse", "agents", "writer");
    fs.mkdirSync(agentDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(projectRoot, { recursive: true, force: true });
  });

  it("exposes a skill installer bound to the project root, keyed by the project-relative skill dir", async () => {
    const zipPath = path.join(projectRoot, "myskill.zip");
    fs.writeFileSync(
      zipPath,
      zipSync({
        "myskill/": new Uint8Array(0),
        "myskill/SKILL.md": strToU8("---\nname: myskill\ndescription: A test skill\n---\n\nDo the thing.\n"),
      }),
    );

    const folder = await createNodeStorage(projectRoot).installSkillZip!(zipPath, ".spherse/skills", new FileWriteMutex());

    expect(folder).toBe("myskill");
    expect(fs.existsSync(path.join(projectRoot, ".spherse", "skills", "myskill", "SKILL.md"))).toBe(true);
  });

  it("writes and reads files under the project root through fsPort", async () => {
    const { fsPort } = createNodeStorage(projectRoot);

    await fsPort.mkdirp("notes");
    await fsPort.writeFile("notes/hello.txt", "hi");

    expect(await fsPort.readFile("notes/hello.txt")).toBe("hi");
    expect(fs.readFileSync(path.join(projectRoot, "notes", "hello.txt"), "utf-8")).toBe("hi");
    await expect(fsPort.writeFile("../outside.txt", "x")).rejects.toThrow(/escaping/);
  });

  it("creates the session store at <agentDir>/sessions.db with logger and change notifications threaded", () => {
    const onSessionChange = vi.fn();
    const { sessionStoreFactory } = createNodeStorage(projectRoot);
    const store = sessionStoreFactory({ agentId: "agent-1", relAgentDir: ".spherse/agents/writer", logger, onSessionChange });

    try {
      expect(logger.info).toHaveBeenCalledWith(
        { agentId: "agent-1", dbPath: path.join(agentDir, "sessions.db") },
        "session db opened for agent",
      );
      expect(fs.existsSync(path.join(agentDir, "sessions.db"))).toBe(true);

      const sessionId = store.createSession("first");
      expect(onSessionChange).toHaveBeenCalledWith({ agentId: "agent-1", sessionId, action: "created" });

      store.appendEvents(
        sessionId,
        [
          { type: "turn/start", seq: 0, time: 1, data: {} },
          { type: "turn/end", seq: 1, time: 2, data: { reason: "completed" } },
        ] as SessionEvent[],
        EVENT_SCHEMA_VERSION,
      );

      expect(store.readEvents(sessionId).map((event) => [event.type, event.seq])).toEqual([
        ["turn/start", 0],
        ["turn/end", 1],
      ]);
      expect(store.listSessions().map((session) => [session.id, session.title])).toEqual([[sessionId, "first"]]);
    } finally {
      store.close();
    }
  });

  it("creates the memory store under the agent dir and writes core memory through the fs port", async () => {
    const storage = createNodeStorage(projectRoot);
    const memory = storage.memoryStoreFactory({ relAgentDir: ".spherse/agents/writer", logger, fsPort: storage.fsPort });

    try {
      const entry = memory.save("a fact", ["tag"]);

      expect(memory.list().map((item) => [item.id, item.content])).toEqual([[entry.id, "a fact"]]);
      expect(fs.existsSync(path.join(agentDir, "memory", "memory.db"))).toBe(true);

      await memory.saveCore("user prefers concise answers");

      expect(await memory.getCore()).toBe("user prefers concise answers");
      expect(fs.readFileSync(path.join(agentDir, "memory", "core.md"), "utf-8")).toBe("user prefers concise answers");
      expect(fs.existsSync(path.join(projectRoot, "memory"))).toBe(false);
    } finally {
      memory.close();
    }
  });
});
