import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mcpGroup } from "../../../methods/mcp-group.js";
import { agentDir, createAgent, dataOf, expectMethodMissing, projectPool, withoutPlugins } from "./support.js";

const MCP_METHODS = ["agents.getMcp", "agents.updateMcp"];

const HTTP_SERVER = { id: "remote", name: "remote", enabled: false, transport: "http", url: "https://mcp.test/s" };

describe("rpc-mcp on a real core project", () => {
  const pool = projectPool();

  afterEach(() => pool.closeAll());

  it("registers exactly the two mcp methods as an optional group", async () => {
    const project = await pool.open({ groups: [mcpGroup] });

    expect(mcpGroup).toMatchObject({ name: "rpc-mcp", inject: ["mcp"], optional: true });
    expect([...project.rpc.methods.keys()]).toEqual(MCP_METHODS);
  });

  it("reads and persists normalized mcp config next to the agent profile", async () => {
    const project = await pool.open({ groups: [mcpGroup] });
    const agent = await createAgent(project);
    const dir = agentDir(project, agent);

    expect(dataOf(await project.call("agents.getMcp", { id: agent.id }))).toEqual({ servers: [] });

    const saved = await project.call("agents.updateMcp", { id: agent.id, servers: [HTTP_SERVER] });
    expect(saved).toMatchObject({ ok: true, data: { servers: [HTTP_SERVER] } });
    expect((await project.call("agents.getMcp", { id: agent.id })).data).toEqual(saved.data);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "mcp.json"), "utf-8"))).toEqual({ servers: [HTTP_SERVER] });
  });

  it("maps unknown agent errors to app error 100", async () => {
    const project = await pool.open({ groups: [mcpGroup] });

    expect(await project.call("agents.getMcp", { id: "nobody" })).toMatchObject({
      ok: false,
      error: { code: 100, message: 'Agent "nobody" not found' },
    });
    expect(await project.call("agents.updateMcp", { id: "nobody", servers: [] })).toMatchObject({
      ok: false,
      error: { code: 100, message: 'Agent "nobody" not found' },
    });
  });

  it("stays dormant and answers -32601 when the mcp plugin is absent", async () => {
    const removal = withoutPlugins("mcp");
    const project = await pool.open({ groups: [mcpGroup], plugins: removal.plugins });

    expect(removal.removed.map((component) => component.name)).toEqual(["mcp"]);
    expect(project.rpc.methods.size).toBe(0);
    expectMethodMissing(await project.call("agents.getMcp", { id: "a1" }), "agents.getMcp");
    expectMethodMissing(await project.call("agents.updateMcp", { id: "a1", servers: [] }), "agents.updateMcp");
  });
});
