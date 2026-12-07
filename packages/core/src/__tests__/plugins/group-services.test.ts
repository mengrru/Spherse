import { afterEach, describe, expect, it, vi } from "vitest";
import { mcpPlugin } from "../../plugins/mcp/index.js";
import { triggerPlugin } from "../../plugins/trigger/index.js";
import { dataPlugin } from "../../plugins/data/index.js";
import { compactionPlugin } from "../../plugins/compaction/index.js";
import { SERVICE_PLUGINS } from "../../plugins/group-services.js";
import type { McpServerConfig } from "../../store/mcp-config.js";
import type { McpServerInfo } from "../../plugins/mcp/types.js";
import { createAgentHost } from "../../host/create-agent-host.js";
import { openProject } from "../../host/open-project.js";
import { assistantMessage, rawService } from "../host/sessions-helpers.js";
import { RUN_CONFIG, openHarness, toolNames, warnings, type Harness } from "../host/plugins-helpers.js";
import {
  cleanupDir,
  createRecordingLogger,
  createTempProject,
  makeStorage,
  writeFile,
  type LogEntry,
  type OpenedProject,
} from "../helpers.js";

const { connectMock } = vi.hoisted(() => ({ connectMock: vi.fn() }));
vi.mock("../../plugins/mcp/mcp-client.js", () => ({ connectMcpServer: connectMock }));

const PROFILE = `---
name: Everything Agent
tools:
  - read_data
  - query_data
  - mutate_data
  - emit_trigger_event
  - manage_trigger
---

Everything agent.`;

let harness: Harness | undefined;

afterEach(async () => {
  connectMock.mockReset();
  vi.restoreAllMocks();
  await harness?.close();
  harness = undefined;
});

describe("SERVICE_PLUGINS", () => {
  it("lists the stateful service plugins in a fixed order: mcp, trigger, data, compaction", () => {
    expect(SERVICE_PLUGINS.map((plugin) => (typeof plugin === "object" && "name" in plugin ? plugin.name : undefined))).toEqual([
      "mcp",
      "trigger",
      "data",
      "compaction",
    ]);
    expect(SERVICE_PLUGINS).toEqual([mcpPlugin, triggerPlugin, dataPlugin, compactionPlugin]);
  });

  it("activates all four together in one project and wires their contributions", async () => {
    connectMock.mockResolvedValue({
      connection: { serverName: "fixture", closed: false, close: vi.fn(async () => undefined) },
      tools: [
        { name: "mcp__fixture_srv1__echo", label: "echo", description: "d", parameters: { type: "object", properties: {} }, execute: vi.fn() },
      ],
      info: { serverName: "fixture", serverId: "srv1", resources: [], resourceTemplates: [], prompts: [] } satisfies McpServerInfo,
    });
    harness = await openHarness({ plugins: [...SERVICE_PLUGINS], profile: PROFILE });
    const h = harness;
    const servers: McpServerConfig[] = [{ id: "srv1", name: "fixture", enabled: true, transport: "stdio", command: "x" }];
    const store = h.opened.handle.agents.get(h.agentId);
    if (!store) throw new Error("no agent store");
    await writeFile(h.opened.root, `${store.getRelAgentDir()}/mcp.json`, JSON.stringify({ servers }));
    await writeFile(h.opened.root, "board.data.json", JSON.stringify({ count: 1 }));
    h.stubs.scripted([assistantMessage("done")]);

    expect(h.opened.handle.ctx.get("mcp")).toBeDefined();
    expect(h.opened.handle.ctx.get("triggers")).toBeDefined();
    expect(h.opened.handle.ctx.get("data")).toBeDefined();

    const sessionId = await h.sessions().createSession(h.agentId);
    await h.sessions().sendMessage(sessionId, "hi", [], () => {});

    expect(toolNames(h.sessions().getTurnContext(sessionId).tools)).toEqual([
      "read_data",
      "query_data",
      "mutate_data",
      "emit_trigger_event",
      "manage_trigger",
      "mcp__fixture_srv1__echo",
    ]);
    expect(await h.opened.handle.ctx.get("data")?.read("board.data.json", { path: "count" })).toMatchObject({ value: 1 });
    expect(await h.opened.handle.ctx.get("triggers")?.list(h.agentId)).toEqual([]);
    expect(
      (await h.sessions().readSessionEventsAfter(h.agentId, sessionId, -1, 100)).map((event) => event.type),
    ).not.toContain("compaction/applied");
    expect(warnings(h.entries)).toEqual([]);
  });

  it("gives each project its own mcp/triggers/data services when the app context isolates those names", async () => {
    const entries: LogEntry[] = [];
    const host = await createAgentHost({ logger: createRecordingLogger(entries) });
    const opened: OpenedProject[] = [];
    try {
      for (let i = 0; i < 2; i += 1) {
        const root = await createTempProject();
        await writeFile(root, ".spherse/project.yaml", `id: iso-${i}\nname: Iso ${i}\ncreated: 1\n`);
        const scope = ["mcp", "triggers", "data"].reduce((ctx, name) => ctx.isolate(name), host.ctx);
        const handle = await openProject(scope, {
          projectRoot: root,
          runConfig: RUN_CONFIG,
          storage: makeStorage(root),
          plugins: [...SERVICE_PLUGINS],
        });
        opened.push({ root, host, handle });
      }
      const [first, second] = opened;

      for (const name of ["mcp", "triggers", "data"] as const) {
        const left = first.handle.ctx.get(name);
        const right = second.handle.ctx.get(name);
        if (!left || !right) throw new Error(`service ${name} missing`);
        expect(rawService(left)).not.toBe(rawService(right));
      }

      await first.handle.fiber.dispose();

      expect(first.handle.ctx.get("mcp")).toBeUndefined();
      expect(second.handle.ctx.get("mcp")).toBeDefined();
      expect(second.handle.ctx.get("triggers")).toBeDefined();
      expect(second.handle.ctx.get("data")).toBeDefined();
      expect(warnings(entries).filter((text) => text.includes("has been registered"))).toEqual([]);
    } finally {
      for (const item of opened) {
        await item.handle.fiber.dispose();
        await cleanupDir(item.root);
      }
      await host.dispose();
    }
  });
});
