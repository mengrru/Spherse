import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentsGroup } from "../../../methods/agents-group.js";
import { agentDir, dataOf, projectPool, type GroupedProject } from "./support.js";

const AGENT_METHODS = [
  "agents.list",
  "agents.get",
  "agents.getRaw",
  "agents.getTheme",
  "agents.create",
  "agents.update",
  "agents.delete",
  "agents.getMcp",
  "agents.updateMcp",
];

const PROFILE = `---
name: Helper
---

You help.`;

const THEME = ".agent{color:red}";

const HTTP_SERVER = { id: "remote", name: "remote", enabled: false, transport: "http", url: "https://mcp.test/s" };

interface CreatedAgent {
  id: string;
  dir: string;
  profilePath: string;
}

async function createViaRpc(project: GroupedProject, extra: Record<string, unknown> = {}): Promise<CreatedAgent> {
  const id = dataOf<{ ok: true; id: string }>(
    await project.call("agents.create", { slugBase: "helper", content: PROFILE, ...extra }),
  ).id;
  const profile = project.handle.agents.getProfile(id);
  if (!profile) throw new Error("profile missing after create");
  return { id, dir: agentDir(project, profile), profilePath: path.join(project.root, ...profile.filePath.split("/")) };
}

const summaryOf = (project: GroupedProject, id: string) => {
  const list = project.handle.agents.list().find((profile) => profile.id === id);
  if (!list) throw new Error("agent missing from the service");
  return list;
};

describe("rpc-agents on a real core project", () => {
  const pool = projectPool();

  afterEach(() => pool.closeAll());

  it("registers exactly the nine agent methods in declaration order", async () => {
    const project = await pool.open({ groups: [agentsGroup] });

    expect([...project.rpc.methods.keys()]).toEqual(AGENT_METHODS);
    expect(agentsGroup).toMatchObject({ name: "rpc-agents", inject: ["agents"], optional: false });
  });

  it("agents.create writes the profile and theme; the read methods return what the service holds", async () => {
    const project = await pool.open({ groups: [agentsGroup] });
    const { id, dir, profilePath } = await createViaRpc(project, { themeContent: THEME });
    const onDisk = fs.readFileSync(profilePath, "utf-8");
    expect(onDisk).toContain("name: Helper");
    expect(onDisk).toContain("You help.");
    expect(fs.readFileSync(path.join(dir, "theme.css"), "utf-8")).toBe(THEME);
    expect(fs.statSync(dir).isDirectory()).toBe(true);

    expect(dataOf(await project.call("agents.get", { id }))).toEqual(project.handle.agents.getProfile(id));
    expect(dataOf(await project.call("agents.getRaw", { id }))).toEqual({ content: onDisk });
    expect(dataOf(await project.call("agents.getTheme", { id }))).toBe(THEME);
    expect(dataOf(await project.call("agents.list"))).toEqual(
      expect.arrayContaining([
        {
          id,
          name: "Helper",
          slug: summaryOf(project, id).slug,
          createdAt: expect.any(Number),
          memoryEnabled: false,
        },
      ]),
    );
  });

  it("agents.getTheme answers an empty string for an agent without a theme", async () => {
    const project = await pool.open({ groups: [agentsGroup] });
    const { id } = await createViaRpc(project);

    expect(dataOf(await project.call("agents.getTheme", { id }))).toBe("");
  });

  it("agents.list takes memoryEnabled from the profile frontmatter", async () => {
    const project = await pool.open({ groups: [agentsGroup] });
    const enabled = await createViaRpc(project, {
      content: `---
name: Remembering
memory:
  enabled: true
---

Remembers.`,
    });
    const disabled = await createViaRpc(project);

    const list = dataOf<Array<{ id: string; memoryEnabled: boolean }>>(await project.call("agents.list"));
    expect(list.find((item) => item.id === enabled.id)?.memoryEnabled).toBe(true);
    expect(list.find((item) => item.id === disabled.id)?.memoryEnabled).toBe(false);
  });

  it("agents.update rewrites the profile and theme through the service", async () => {
    const project = await pool.open({ groups: [agentsGroup] });
    const { id, profilePath } = await createViaRpc(project);

    expect(dataOf(await project.call("agents.update", { id, content: PROFILE.replace("Helper", "Helper v2") }))).toEqual({
      ok: true,
      id,
    });
    expect(dataOf(await project.call("agents.get", { id }))).toMatchObject({ id, name: "Helper v2" });
    expect(fs.readFileSync(profilePath, "utf-8")).toContain("name: Helper v2");

    await project.call("agents.update", { id, content: PROFILE.replace("Helper", "Helper v2"), themeContent: THEME });
    expect(fs.readFileSync(path.join(path.dirname(profilePath), "theme.css"), "utf-8")).toBe(THEME);
  });

  it("agents.delete removes the agent from the service and the disk", async () => {
    const project = await pool.open({ groups: [agentsGroup] });
    const { id, dir } = await createViaRpc(project);

    expect(dataOf(await project.call("agents.delete", { id }))).toEqual({ ok: true });

    expect(project.handle.agents.get(id)).toBeUndefined();
    expect(fs.existsSync(dir)).toBe(false);
    expect(await project.call("agents.get", { id })).toMatchObject({
      ok: false,
      error: { code: 100, message: "Agent not found" },
    });
    expect(await project.call("agents.getRaw", { id })).toMatchObject({
      ok: false,
      error: { code: 100, message: "Agent not found" },
    });
    expect(dataOf(await project.call("agents.delete", { id: "nobody" }))).toEqual({ ok: true });
  });

  it("agents.getMcp and agents.updateMcp persist the normalized config next to the profile", async () => {
    const project = await pool.open({ groups: [agentsGroup] });
    const { id, dir } = await createViaRpc(project);

    expect(dataOf(await project.call("agents.getMcp", { id }))).toEqual({ servers: [] });

    const saved = await project.call("agents.updateMcp", { id, servers: [HTTP_SERVER] });
    expect(saved).toMatchObject({ ok: true, data: { servers: [HTTP_SERVER] } });
    expect((await project.call("agents.getMcp", { id })).data).toEqual(saved.data);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "mcp.json"), "utf-8"))).toEqual({ servers: [HTTP_SERVER] });
  });

  it("maps service failures without writing anything", async () => {
    const project = await pool.open({ groups: [agentsGroup] });
    const { id } = await createViaRpc(project);
    const agentsDir = path.join(project.root, ".spherse", "agents");
    const before = fs.readdirSync(agentsDir).length;

    expect(await project.call("agents.create", { slugBase: "bad", content: "no frontmatter name" })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "agent profile name is required" },
    });
    expect(await project.call("agents.create", { slugBase: "", content: PROFILE })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for agents.create" },
    });
    expect(await project.call("agents.update", { id: "nobody", content: PROFILE })).toMatchObject({
      ok: false,
      error: { code: 100, message: 'Agent "nobody" not found' },
    });
    expect(await project.call("agents.updateMcp", { id: "nobody", servers: [] })).toMatchObject({
      ok: false,
      error: { code: 100, message: 'Agent "nobody" not found' },
    });
    expect(await project.call("agents.getMcp", { id })).toMatchObject({ ok: true, data: { servers: [] } });
    expect(fs.readdirSync(agentsDir).length).toBe(before);
  });
});
