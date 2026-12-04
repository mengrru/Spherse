import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

const DATA_AGENT_PROFILE = `---
name: Data Agent
tools:
  - read_data
  - query_data
  - mutate_data
---

Data assembly contract agent.`;

describe("data store assembly contract (real project services, no mocks)", () => {
  let tmpDir: string;
  let project: TestProject;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-data-asm-"));
    project = await openTestProject(tmpDir);
  });

  afterAll(async () => {
    await closeTestProject(project);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("runtime exposes a working DataStore wired into default capabilities", async () => {
    const dataStore = project.handle.ctx.get("data");
    expect(dataStore).toBeDefined();
    const w = await dataStore!.rawSet("board.data.json", "score", 7);
    expect(w.version).toMatch(/^[0-9a-f]{64}$/);
    const r = await dataStore!.read("board.data.json", { key: "score" });
    expect(r.value).toBe(7);
    const onDisk = JSON.parse(fs.readFileSync(path.join(tmpDir, "board.data.json"), "utf8"));
    expect(onDisk).toEqual({ score: 7 });
  });

  it("data capability tools are mounted in the default tool set", async () => {
    const agent = await project.handle.agents.create("data-agent", DATA_AGENT_PROFILE);
    const sessionId = await project.handle.sessions.createSession(agent.id);
    const toolNames = project.handle.sessions.getTurnContext(sessionId).tools.map((tool) => tool.name);
    expect(toolNames).toEqual(expect.arrayContaining(["read_data", "query_data", "mutate_data"]));
  });
});
