import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentHost, type AgentHost } from "../../../host/create-agent-host.js";
import { openProject, type OpenProjectHandle } from "../../../host/open-project.js";
import { compactionPlugin } from "../../../plugins/compaction/index.js";
import { dataPlugin } from "../../../plugins/data/index.js";
import { mcpPlugin } from "../../../plugins/mcp/index.js";
import { triggerPlugin } from "../../../plugins/trigger/index.js";
import { ForbiddenKeyError, VersionConflictError } from "../../../plugins/data/types.js";
import type { TriggerEntry } from "../../../types.js";
import { installBrowserPolyfills } from "../../host/browser-polyfills.js";
import { createBrowserStorage, type BrowserStorage } from "../../host/browser-storage.js";

installBrowserPolyfills();

const PROFILE = `---
name: Browser Agent
tools:
  - read_data
  - mutate_data
  - emit_trigger_event
---

Browser agent.`;

describe("service plugins (browser mode: OPFS + IndexedDB)", () => {
  let host: AgentHost;
  let handle: OpenProjectHandle | undefined;
  let browser: BrowserStorage | undefined;

  beforeEach(async () => {
    host = await createAgentHost();
  });

  afterEach(async () => {
    await handle?.fiber.dispose();
    handle = undefined;
    await host.dispose();
    await browser?.destroy();
    browser = undefined;
  });

  const open = async (): Promise<OpenProjectHandle> => {
    const rootName = `service-plugins-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    browser = await createBrowserStorage(rootName);
    await browser.storage.fsPort.writeFile(".spherse/project.yaml", "id: browser-services\nname: Browser\ncreated: 1\n");
    handle = await openProject(host.ctx, {
      projectRoot: `/${rootName}`,
      storage: browser.storage,
      plugins: [mcpPlugin, triggerPlugin, dataPlugin, compactionPlugin],
    });
    return handle;
  };

  it("provides mcp, triggers and data on the platform ports and mounts the tools of trigger and data", async () => {
    const project = await open();
    const agent = await project.agents.create("browser-agent", PROFILE);
    void project.agents.get(agent.id)!.sessions;
    await browser!.ready();
    const data = project.ctx.get("data");
    const triggers = project.ctx.get("triggers");
    const mcp = project.ctx.get("mcp");
    if (!data || !triggers || !mcp) throw new Error("service plugins did not provide their services");

    await expect(data.rawSet("board.data.json", "$manifest", {})).rejects.toThrow(ForbiddenKeyError);
    await data.rawSet("board.data.json", "score", 42);
    expect(await browser!.storage.fsPort.readFile("board.data.json")).toBe('{\n  "score": 42\n}');

    await browser!.storage.fsPort.writeFile(
      "tasks.data.json",
      JSON.stringify({
        $manifest: {
          version: 1,
          mutations: {
            addTask: { op: "append", path: "tasks", fields: { title: { type: "string", required: true } } },
          },
        },
        tasks: [],
      }),
    );
    const v0 = (await data.read("tasks.data.json", { path: "tasks" })).version;
    const m1 = await data.mutate("tasks.data.json", "addTask", { title: "opfs-1" }, { ifVersion: v0 });
    await expect(
      data.mutate("tasks.data.json", "addTask", { title: "opfs-stale" }, { ifVersion: v0 }),
    ).rejects.toThrow(VersionConflictError);
    const refreshed = await data.read("tasks.data.json", { path: "tasks", ifVersion: v0 });
    expect(refreshed.unchanged).toBeUndefined();
    expect(refreshed.version).toBe(m1.version);
    expect(refreshed.total).toBe(1);

    const entry: TriggerEntry = {
      id: "browser-trigger",
      enabled: true,
      type: "time",
      cron: "0 9 * * *",
      mode: "new_session",
      message: "daily {{date}}",
      notify: false,
      createdAt: 1,
      updatedAt: 1,
    };
    await triggers.create(agent.id, entry);
    expect(await triggers.list(agent.id)).toEqual([entry]);
    expect((await triggers.listProject()).map((item) => [item.agentId, item.entry.id])).toEqual([[agent.id, entry.id]]);
    expect(await browser!.storage.fsPort.readFile(`.spherse/agents/${agent.slug}/triggers/index.yml`)).toContain("browser-trigger");

    expect(await mcp.load(agent.id)).toMatchObject({ tools: [], info: [], revision: 0 });

    const sessionId = await project.sessions.createSession(agent.id);
    expect(project.sessions.getTurnContext(sessionId).tools.map((tool) => tool.name)).toEqual([
      "read_data",
      "mutate_data",
      "emit_trigger_event",
    ]);
    expect(project.sessions.getTurnContext(sessionId).systemPrompt).not.toContain("<mcp-context>");
  });
});
