import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Context as Ctx } from "../../../cordis.js";
import { makeMcpToolName, type McpServerConfig } from "../../../store/mcp-config.js";
import type { McpServerInfo } from "../../../plugins/mcp/types.js";
import { mcpPlugin } from "../../../plugins/mcp/index.js";
import type { McpService } from "../../../plugins/mcp/mcp-service.js";
import { assistantMessage, toolCallMessage } from "../../host/sessions-helpers.js";
import {
  fakeTool,
  openHarness,
  pluginOf,
  texts,
  toolNames,
  warnings,
  type Harness,
} from "../../host/plugins-helpers.js";
import { cleanupDir, writeFile } from "../../helpers.js";

const { connectMock } = vi.hoisted(() => ({ connectMock: vi.fn() }));
vi.mock("../../../plugins/mcp/mcp-client.js", () => ({ connectMcpServer: connectMock }));

type Plugins = NonNullable<Parameters<typeof openHarness>[0]>["plugins"];

const DONE = assistantMessage("done");
const STDIO: McpServerConfig = { id: "srv1", name: "fixture", enabled: true, transport: "stdio", command: "x" };
const PROFILE = `---
name: Test Agent
tools:
  - builtin_tool
---

Test agent for mcp.`;

interface McpHarness extends Harness {
  readonly sessionId: string;
}

let harness: Harness | undefined;

afterEach(async () => {
  connectMock.mockReset();
  vi.restoreAllMocks();
  await harness?.close();
  harness = undefined;
});

const baseToolsPlugin = (extra: readonly string[] = []) =>
  pluginOf("base-tools", (ctx: Ctx) => {
    ctx.on("agent/tools", (_scope, tools) => {
      tools.push(fakeTool("builtin_tool"), ...extra.map((name) => fakeTool(name)));
    });
  });

function makeTool(name: string, execute?: AgentTool["execute"]): AgentTool {
  return {
    name,
    label: name,
    description: "tool d",
    parameters: { type: "object", properties: {} },
    execute: execute ?? vi.fn(),
  };
}

function makeConnection() {
  const state = { closed: false };
  const close = vi.fn(async () => {
    state.closed = true;
  });
  return {
    close,
    serverName: "fixture",
    get closed() {
      return state.closed;
    },
  };
}

function okConnect(tools: AgentTool[], info: Partial<McpServerInfo> = {}) {
  const connection = makeConnection();
  const prompts = info.prompts ?? [];
  const resources = info.resources ?? [];
  return {
    connection,
    tools,
    info: {
      serverName: info.serverName ?? "fixture",
      serverId: "srv1",
      resources,
      resourceTemplates: [],
      prompts,
      capabilities: { resources: resources.length > 0, prompts: prompts.length > 0 },
      ...info,
    } as McpServerInfo,
  };
}

const configRecord = (config: McpServerConfig): Record<string, unknown> => config as unknown as Record<string, unknown>;

async function writeMcpConfig(h: Harness, servers: McpServerConfig[]): Promise<void> {
  const store = h.opened.handle.agents.get(h.agentId);
  if (!store) throw new Error("no agent store");
  await writeFile(h.opened.root, `${store.getRelAgentDir()}/mcp.json`, JSON.stringify({ servers }));
}

interface BootOptions {
  readonly plugins?: Plugins;
  readonly baseExtra?: readonly string[];
  readonly profile?: string;
}

async function boot(servers: McpServerConfig[], options: BootOptions = {}): Promise<McpHarness> {
  const { plugins = [], baseExtra = [], profile = PROFILE } = options;
  harness = await openHarness({ plugins: [baseToolsPlugin(baseExtra), ...plugins, mcpPlugin], profile });
  await writeMcpConfig(harness, servers);
  const sessionId = await harness.sessions().createSession(harness.agentId);
  return Object.assign(harness, { sessionId });
}

const mcpOf = (h: Harness): McpService => {
  const mcp = h.opened.handle.ctx.get("mcp");
  if (!mcp) throw new Error("mcp service missing");
  return mcp;
};

describe("mcpPlugin on agent/turn/before", () => {
  it("merges namespaced tools and writes the <mcp-context> region on the first turn", async () => {
    connectMock.mockResolvedValueOnce(okConnect([makeTool("mcp__fixture_srv1__echo")], { prompts: [{ name: "p1" }] }));
    const h = await boot([STDIO]);
    const stream = h.stubs.scripted([DONE]);
    const context = () => h.sessions().getTurnContext(h.sessionId);

    expect(toolNames(context().tools)).toEqual(["builtin_tool"]);
    expect(connectMock).not.toHaveBeenCalled();

    await h.sessions().sendMessage(h.sessionId, "one", [], () => {});

    expect(toolNames(context().tools)).toEqual(["builtin_tool", "mcp__fixture_srv1__echo"]);
    const prompt = context().systemPrompt;
    expect(prompt).toContain("Test agent for mcp.");
    expect(prompt).toContain(
      `<mcp-context>\n<server name="fixture" capabilities="prompts">\n<prompts>\n<prompt name="p1"></prompt>\n</prompts>\n</server>\n</mcp-context>`,
    );
    expect(prompt.match(/<mcp-context>/g)).toHaveLength(1);
    const sent = stream.calls()[0].messages[0] as { role: string; content: string };
    expect(sent.role).toBe("system");
    expect(sent.content).toContain('<mcp-context>\n<server name="fixture" capabilities="prompts">');
    expect(sent.content.endsWith("</mcp-context>")).toBe(true);
    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(mcpOf(h).revision(h.agentId)).toBe(1);
  });

  it("replaces the namespace and the region wholesale when the revision changes after a config change", async () => {
    const first = okConnect([makeTool("mcp__fixture_srv1__a"), makeTool("mcp__fixture_srv1__b")], {
      prompts: [{ name: "p1" }],
    });
    connectMock.mockResolvedValueOnce(first);
    const h = await boot([STDIO]);
    h.stubs.scripted([DONE]);
    const context = () => h.sessions().getTurnContext(h.sessionId);
    await h.sessions().sendMessage(h.sessionId, "one", [], () => {});
    expect(context().systemPrompt).toContain('prompt name="p1"');

    connectMock.mockResolvedValueOnce(okConnect([makeTool("mcp__fixture_srv1__c")], { prompts: [{ name: "p2" }] }));
    await h.opened.handle.agents.updateMcp(h.agentId, { servers: [configRecord(STDIO)] });
    expect(first.connection.close).toHaveBeenCalledTimes(1);

    await h.sessions().sendMessage(h.sessionId, "two", [], () => {});

    expect(toolNames(context().tools)).toEqual(["builtin_tool", "mcp__fixture_srv1__c"]);
    expect(context().systemPrompt).not.toContain('prompt name="p1"');
    expect(context().systemPrompt).toContain('prompt name="p2"');
    expect(context().systemPrompt.match(/<mcp-context>/g)).toHaveLength(1);
    expect(context().systemPrompt).toContain("Test agent for mcp.");
    expect(connectMock).toHaveBeenCalledTimes(2);
  });

  it("skips the merge while the revision is unchanged and re-merges after agent/reload dropped the memo", async () => {
    connectMock.mockResolvedValue(okConnect([makeTool("mcp__fixture_srv1__a")]));
    const replaced: Array<[string, string[]]> = [];
    let spied = false;
    const h = await boot([STDIO], {
      plugins: [
        pluginOf("probe", (ctx: Ctx) => {
          ctx.on("agent/turn/before", (_scope, turn) => {
            if (spied) return;
            spied = true;
            const original = turn.tools.replaceNamespace.bind(turn.tools);
            vi.spyOn(turn.tools, "replaceNamespace").mockImplementation((namespace, tools) => {
              replaced.push([namespace, toolNames(tools)]);
              original(namespace, tools);
            });
          });
        }),
      ],
    });
    h.stubs.scripted([DONE]);
    const tools = () => toolNames(h.sessions().getTurnContext(h.sessionId).tools);

    await h.sessions().sendMessage(h.sessionId, "one", [], () => {});
    await h.sessions().sendMessage(h.sessionId, "two", [], () => {});

    expect(replaced).toEqual([["mcp__", ["mcp__fixture_srv1__a"]]]);
    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(tools()).toEqual(["builtin_tool", "mcp__fixture_srv1__a"]);

    await h.opened.handle.agents.update(h.agentId, PROFILE.replace("Test agent for mcp.", "Reloaded prompt body."));
    await h.sessions().sendMessage(h.sessionId, "three", [], () => {});

    expect(replaced).toEqual([
      ["mcp__", ["mcp__fixture_srv1__a"]],
      ["mcp__", ["mcp__fixture_srv1__a"]],
    ]);
    expect(tools()).toEqual(["builtin_tool", "mcp__fixture_srv1__a"]);
    expect(h.sessions().getTurnContext(h.sessionId).systemPrompt).toContain("Reloaded prompt body.");
  });

  it("drops every mcp tool and the context region when the last server is removed", async () => {
    connectMock.mockResolvedValueOnce(okConnect([makeTool("mcp__fixture_srv1__a")], { instructions: "use file:// URIs" }));
    const h = await boot([STDIO]);
    h.stubs.scripted([DONE]);
    const context = () => h.sessions().getTurnContext(h.sessionId);
    await h.sessions().sendMessage(h.sessionId, "one", [], () => {});
    const base = context().systemPrompt.replace(/\n\n<mcp-context>[\s\S]*$/, "");
    expect(base).not.toContain("mcp-context");

    await h.opened.handle.agents.updateMcp(h.agentId, { servers: [] });
    await h.sessions().sendMessage(h.sessionId, "two", [], () => {});

    expect(toolNames(context().tools)).toEqual(["builtin_tool"]);
    expect(context().systemPrompt).toBe(base);
    expect(connectMock).toHaveBeenCalledTimes(1);
  });

  it("leaves the turn and the session usable when the server cannot be connected", async () => {
    connectMock.mockRejectedValue(new Error("server down"));
    const h = await boot([STDIO]);
    const stream = h.stubs.scripted([DONE]);

    await expect(h.sessions().sendMessage(h.sessionId, "hi", [], () => {})).resolves.toBeUndefined();

    expect(toolNames(h.sessions().getTurnContext(h.sessionId).tools)).toEqual(["builtin_tool"]);
    expect(h.sessions().getTurnContext(h.sessionId).systemPrompt).not.toContain("mcp-context");
    expect(stream.calls()).toHaveLength(1);
    expect(await h.sessions().getSessionHistory(h.agentId, h.sessionId)).toHaveLength(2);
  });

  it("a tool colliding with a mounted tool raises ConflictError inside the hook; it is warned, the turn continues and the merge is retried", async () => {
    const colliding = makeMcpToolName("fixture", "srv1", "echo");
    connectMock.mockResolvedValue(okConnect([makeTool(colliding), makeTool("mcp__fixture_srv1__ok")]));
    const h = await boot([STDIO], {
      baseExtra: [colliding],
      profile: PROFILE.replace("  - builtin_tool", `  - builtin_tool\n  - ${colliding}`),
    });
    const stream = h.stubs.scripted([DONE]);

    await expect(h.sessions().sendMessage(h.sessionId, "one", [], () => {})).resolves.toBeUndefined();
    await expect(h.sessions().sendMessage(h.sessionId, "two", [], () => {})).resolves.toBeUndefined();

    const failed = warnings(h.entries).filter((text) => text.includes("mcp merge hook failed"));
    expect(failed).toHaveLength(2);
    expect(failed[0]).toContain("conflicts with a mounted tool");
    expect(toolNames(h.sessions().getTurnContext(h.sessionId).tools)).toEqual(["builtin_tool", colliding]);
    expect(h.sessions().getTurnContext(h.sessionId).systemPrompt).not.toContain("<mcp-context>");
    expect(stream.calls()).toHaveLength(2);
  });

  it("two tools with the same name inside the namespace raise ConflictError and nothing from the namespace is mounted", async () => {
    connectMock.mockResolvedValue(okConnect([makeTool("mcp__fixture_srv1__dup"), makeTool("mcp__fixture_srv1__dup")]));
    const h = await boot([STDIO]);
    h.stubs.scripted([DONE]);

    await h.sessions().sendMessage(h.sessionId, "one", [], () => {});

    expect(warnings(h.entries).some((text) => text.includes("another tool in namespace"))).toBe(true);
    expect(toolNames(h.sessions().getTurnContext(h.sessionId).tools)).toEqual(["builtin_tool"]);
  });

  it("disposing the project closes every connection", async () => {
    const first = okConnect([makeTool("mcp__fixture_srv1__a")]);
    connectMock.mockResolvedValueOnce(first);
    const h = await boot([STDIO]);
    h.stubs.scripted([DONE]);
    await h.sessions().sendMessage(h.sessionId, "one", [], () => {});
    harness = undefined;

    await h.opened.handle.fiber.dispose();
    await h.opened.host.dispose();
    await cleanupDir(h.opened.root);

    expect(first.connection.close).toHaveBeenCalledTimes(1);
  });

  it("agent/deleted invalidates the agent: connections close and the revision moves", async () => {
    const first = okConnect([makeTool("mcp__fixture_srv1__a")]);
    connectMock.mockResolvedValueOnce(first);
    const h = await boot([STDIO]);
    h.stubs.scripted([DONE]);
    await h.sessions().sendMessage(h.sessionId, "one", [], () => {});
    const mcp = mcpOf(h);
    expect(mcp.revision(h.agentId)).toBe(1);

    await h.opened.handle.deleteAgent(h.agentId);

    expect(first.connection.close).toHaveBeenCalledTimes(1);
    expect(await mcp.load(h.agentId)).toMatchObject({ tools: [], info: [], revision: 2 });
  });
});

describe("mcp tools through the approval gate", () => {
  const UNTRUSTED = makeMcpToolName("alpha", "id-alpha", "ping");
  const TRUSTED = makeMcpToolName("beta", "id-beta", "ping");

  async function bootTwoServers(profile = PROFILE): Promise<{ h: McpHarness; execute: ReturnType<typeof vi.fn> }> {
    const execute = vi.fn(async () => ({ content: [{ type: "text" as const, text: "pong" }], details: {} }));
    const servers: McpServerConfig[] = [
      { id: "id-alpha", name: "alpha", enabled: true, transport: "stdio", command: "a" },
      { id: "id-beta", name: "beta", enabled: true, transport: "stdio", command: "b", trusted: true },
    ];
    connectMock.mockImplementation(async (server: McpServerConfig) =>
      okConnect([makeTool(makeMcpToolName(server.name, server.id, "ping"), execute)], {
        serverName: server.name,
        serverId: server.id,
      }),
    );
    const h = await boot(servers, { profile });
    return { h, execute };
  }

  const toolResults = async (h: McpHarness) =>
    (await h.sessions().getSessionHistory(h.agentId, h.sessionId))
      .filter((message) => (message as { role?: string }).role === "toolResult") as unknown as Array<{
      content: unknown;
      details: unknown;
    }>;

  it("asks approval for untrusted servers and runs trusted servers without asking", async () => {
    const { h, execute } = await bootTwoServers();
    h.stubs.scripted([
      toolCallMessage([
        { id: "tc-1", name: UNTRUSTED, arguments: {} },
        { id: "tc-2", name: TRUSTED, arguments: {} },
      ]),
      DONE,
    ]);
    const asked: string[] = [];

    await h.sessions().sendMessage(h.sessionId, "hi", [], (event) => {
      if (event.type !== "control_request") return;
      asked.push(`${event.kind}:${event.toolName}`);
      h.sessions().resolveControlRequest(h.sessionId, event.requestId, { approved: true });
    });

    expect(asked).toEqual([`approval:${UNTRUSTED}`]);
    expect(execute).toHaveBeenCalledTimes(2);
    expect((await toolResults(h)).map((result) => texts(result.content))).toEqual(["pong", "pong"]);
  });

  it("a rejected approval returns the details.rejected result shape without executing the tool", async () => {
    const { h, execute } = await bootTwoServers();
    h.stubs.scripted([toolCallMessage([{ id: "tc-9", name: UNTRUSTED, arguments: {} }]), DONE]);

    await h.sessions().sendMessage(h.sessionId, "hi", [], (event) => {
      if (event.type === "control_request") {
        h.sessions().resolveControlRequest(h.sessionId, event.requestId, { approved: false, reason: "nope" });
      }
    });

    expect(execute).not.toHaveBeenCalled();
    const [rejected] = await toolResults(h);
    expect(texts(rejected.content)).toBe("Execution rejected by user: nope.");
    expect(rejected.details).toEqual({ rejected: true, reason: "nope" });
  });

  it("yolo agents run untrusted tools without approval", async () => {
    const { h, execute } = await bootTwoServers(PROFILE.replace("tools:", "yolo: true\ntools:"));
    h.stubs.scripted([toolCallMessage([{ id: "tc-1", name: UNTRUSTED, arguments: {} }]), DONE]);
    const asked: string[] = [];

    await h.sessions().sendMessage(h.sessionId, "hi", [], (event) => {
      if (event.type === "control_request") asked.push(event.toolName);
    });

    expect(asked).toEqual([]);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
