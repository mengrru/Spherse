import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

describe("agent mcp contract: real project services through rpc methods", () => {
  let tmpDir: string;
  let project: TestProject;
  let agentId: string;
  let agentDir: string;
  let changes: Array<{ agentId: string; action: string }>;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-mcp-contract-"));
    project = await openTestProject(tmpDir, { projectName: "Contract" });
    const created = await project.handle.agents.create(
      "contract-agent",
      "---\nname: Contract Agent\n---\nbody",
    );
    agentId = created.id;
    agentDir = path.join(tmpDir, ".spherse/agents", created.slug);

    changes = [];
    project.rpc.channels.get("agent")!.attach((event) => {
      changes.push(event.payload as { agentId: string; action: string });
    });
  });

  afterAll(async () => {
    await closeTestProject(project);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("agents.updateMcp persists through the agents service and broadcasts agent_updated", async () => {
    const frame = await project.call("agents.updateMcp", {
      id: agentId,
      servers: [{ id: "s1", name: "fs", enabled: true, transport: "stdio", command: "npx" }],
    });
    expect(frame).toMatchObject({ type: "result", ok: true });
    const data = frame.data as { servers: Array<{ id: string }> };
    expect(data.servers).toHaveLength(1);

    const stored = JSON.parse(
      fs.readFileSync(path.join(agentDir, "mcp.json"), "utf-8"),
    ) as { servers: Array<{ id: string }> };
    expect(stored.servers[0].id).toBe("s1");

    expect(changes).toContainEqual({ agentId, action: "updated" });
  });

  it("agents.getMcp reads back the saved config", async () => {
    const frame = await project.call("agents.getMcp", { id: agentId });
    expect(frame).toMatchObject({ type: "result", ok: true });
    const data = frame.data as { servers: Array<{ id: string; transport: string }> };
    expect(data.servers[0].id).toBe("s1");
    expect(data.servers[0].transport).toBe("stdio");
  });

  it("agents.updateMcp rejects the removed sse transport with invalid params", async () => {
    const frame = await project.call("agents.updateMcp", {
      id: agentId,
      servers: [{ id: "s2", name: "old", enabled: true, transport: "sse", url: "https://x/sse" }],
    });
    expect(frame).toMatchObject({ type: "result", ok: false, error: { code: -32602 } });
  });

  it("agents.updateMcp for a missing agent maps to app error 100", async () => {
    const frame = await project.call("agents.updateMcp", {
      id: "nope",
      servers: [],
    });
    expect(frame).toMatchObject({ type: "result", ok: false, error: { code: 100 } });
  });
});
