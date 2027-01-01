import { afterEach, describe, expect, it } from "vitest";
import { rpcMethodSchemas } from "@spherse/contracts";
import { agentsGroup } from "../../../methods/agents-group.js";
import { contentGroup } from "../../../methods/content-group.js";
import { dataGroup } from "../../../methods/data-group.js";
import { debugGroup } from "../../../methods/debug-group.js";
import { mcpGroup } from "../../../methods/mcp-group.js";
import { memoryGroup } from "../../../methods/memory-group.js";
import { sessionsGroup } from "../../../methods/sessions-group.js";
import { settingsProjectGroup } from "../../../methods/settings-project-group.js";
import { skillsGroup } from "../../../methods/skills-group.js";
import { triggersGroup } from "../../../methods/triggers-group.js";
import { projectMethodIndex, type AnyRpcGroup } from "../../../registry/index.js";
import { dataOf, expectMethodMissing, projectPool, withoutPlugins } from "./support.js";

const GROUPS: ReadonlyArray<AnyRpcGroup> = [
  sessionsGroup,
  agentsGroup,
  mcpGroup,
  memoryGroup,
  triggersGroup,
  contentGroup,
  dataGroup,
  settingsProjectGroup,
  debugGroup,
  skillsGroup,
];

const DECLARED: Array<[string, string[], boolean, string[]]> = [
  [
    "rpc-sessions",
    ["sessions"],
    false,
    [
      "sessions.listProject",
      "sessions.search",
      "sessions.listByAgent",
      "sessions.get",
      "sessions.create",
      "sessions.messages",
      "sessions.messagesPage",
      "sessions.rename",
      "sessions.delete",
      "sessions.status",
      "sessions.sendMessage",
    ],
  ],
  [
    "rpc-agents",
    ["agents"],
    false,
    [
      "agents.list",
      "agents.get",
      "agents.getRaw",
      "agents.getTheme",
      "agents.create",
      "agents.update",
      "agents.delete",
    ],
  ],
  ["rpc-mcp", ["mcp"], true, ["agents.getMcp", "agents.updateMcp"]],
  [
    "rpc-memory",
    ["memory"],
    true,
    [
      "agents.getMemoryConfig",
      "agents.updateMemoryConfig",
      "agents.listMemoryEntries",
      "agents.updateMemoryEntry",
      "agents.deleteMemoryEntry",
    ],
  ],
  [
    "rpc-triggers",
    ["triggers"],
    true,
    [
      "triggers.list",
      "triggers.listProject",
      "triggers.get",
      "triggers.create",
      "triggers.update",
      "triggers.delete",
      "triggers.run",
      "triggers.resetBinding",
      "triggers.logs",
      "bus.emitTriggerEvent",
    ],
  ],
  [
    "rpc-content",
    ["project"],
    false,
    [
      "content.stat",
      "content.read",
      "content.list",
      "content.save",
      "content.rename",
      "content.delete",
      "content.mkdir",
      "content.touch",
      "content.fileTree",
      "attachments.delete",
    ],
  ],
  ["rpc-data", ["data"], true, ["data.read", "data.query", "data.mutate", "data.rawSet", "data.rawDelete"]],
  [
    "rpc-settings-project",
    ["project"],
    false,
    [
      "settings.getBasicInfo",
      "settings.updateBasicInfo",
      "settings.getAiAccess",
      "settings.updateAiAccess",
      "settings.getWelcomePage",
      "settings.updateWelcomePage",
      "settings.getSidePanel",
      "settings.updateSidePanel",
      "settings.getFloatingPanels",
      "settings.addFloatingPanel",
      "settings.updateFloatingPanel",
      "settings.removeFloatingPanel",
      "settings.getTheme",
      "settings.updateTheme",
    ],
  ],
  ["rpc-debug", ["sessions"], false, ["debug.turnContext", "debug.sessionEvents"]],
  ["rpc-skills", ["project"], false, ["skills.create", "skills.list"]],
];

const allMethods = (): string[] => DECLARED.flatMap(([, , , methods]) => methods);

describe("project-level base groups: shape and wire compatibility", () => {
  it("declares the ten project-level groups with their inject, optional flag and methods", () => {
    expect(
      GROUPS.map((group) => [group.name, group.inject ?? [], group.optional, [...group.methodSchemas.keys()]]),
    ).toEqual(DECLARED);
    expect(DECLARED.filter(([, , optional]) => optional).map(([name]) => name)).toEqual([
      "rpc-mcp",
      "rpc-memory",
      "rpc-triggers",
      "rpc-data",
    ]);
  });

  it("covers the project-level base methods exactly once", () => {
    const index = projectMethodIndex(GROUPS);
    const methods = allMethods();

    expect(new Set(methods).size).toBe(methods.length);
    expect(methods).toHaveLength(68);
    expect([...index.keys()]).toEqual(methods);
  });

  it("keeps every params schema identical to the contract map", () => {
    for (const [index, group] of GROUPS.entries()) {
      expect([...group.methodSchemas.keys()]).toEqual(DECLARED[index][3]);
      for (const [name, schema] of group.methodSchemas) {
        expect(schema.params, `params schema drift for ${name}`).toBe(
          rpcMethodSchemas[name as keyof typeof rpcMethodSchemas].params,
        );
      }
    }
  });
});

describe("project-level base groups mounted together on a real core project", () => {
  const pool = projectPool();

  afterEach(() => pool.closeAll());

  it("registers all sixty methods in group order, routes unknown projects to 100 and empties with the project", async () => {
    const project = await pool.open({ groups: GROUPS });

    expect(project.rpc.methods.size).toBe(68);
    expect([...project.rpc.methods.keys()]).toEqual(allMethods());
    expect(
      await project.dispatch("sessions.get", { projectId: "nobody", agentId: "a1", sessionId: "s1" }),
    ).toMatchObject({ ok: false, error: { code: 100, message: "Unknown project: nobody" } });
    expect(await project.dispatch("connection.info", { projectId: "p1" })).toMatchObject({
      ok: false,
      error: { code: -32601, message: "Method not found: connection.info" },
    });
    expect(await project.dispatch("triggers.list", { projectId: project.projectId })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for triggers.list" },
    });

    await project.handle.fiber.dispose();

    expect(project.rpc.methods.size).toBe(0);
  });

  it("mounts the required groups while all four capability plugins are absent and only their methods are missing", async () => {
    const removal = withoutPlugins("mcp", "memory", "trigger", "data");
    const project = await pool.open({ groups: GROUPS, plugins: removal.plugins });
    expect(removal.removed.map((component) => component.name).sort()).toEqual(["data", "mcp", "memory", "trigger"]);

    const optionalMethods = DECLARED.filter(([, , optional]) => optional).flatMap(([, , , methods]) => methods);
    const requiredMethods = allMethods().filter((name) => !optionalMethods.includes(name));
    expect(optionalMethods).toHaveLength(22);
    expect([...project.rpc.methods.keys()]).toEqual(requiredMethods);
    expect(requiredMethods).toHaveLength(46);

    for (const [method, params] of [
      ["agents.getMcp", { id: "a1" }],
      ["agents.getMemoryConfig", { id: "a1" }],
      ["triggers.list", { agentId: "a1" }],
      ["bus.emitTriggerEvent", { eventName: "user:ping" }],
      ["data.read", { file: "board.data.json", key: "score" }],
    ] as const) {
      expectMethodMissing(await project.call(method, params), method);
    }
    expect(projectMethodIndex(GROUPS).size).toBe(68);
    expect(dataOf(await project.call("settings.getSidePanel"))).toEqual({ ok: true, path: null });
    expect(dataOf<Array<{ name: string }>>(await project.call("agents.list")).length).toBeGreaterThan(0);
  });
});
