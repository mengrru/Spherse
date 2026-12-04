import { afterEach, describe, expect, it } from "vitest";
import { createAgentHost, type AgentHost } from "../../host/create-agent-host.js";
import { openProject, type OpenProjectHandle } from "../../host/open-project.js";
import { installBrowserPolyfills } from "../host/browser-polyfills.js";
import { createBrowserStorage, type BrowserStorage } from "../host/browser-storage.js";
import { TOOL_PLUGINS } from "../../plugins/group-tools.js";
import { collectBlocks, collectFeatureTools, collectTools, fakeScope, toolByName } from "./helpers.js";
import { memoryService } from "./memory/memory-helpers.js";

installBrowserPolyfills();

const WHITELISTED = [
  "read_file",
  "write_file",
  "edit_file",
  "list_files",
  "search_content",
  "move_file",
  "copy_file",
  "generate_image",
  "load_skill",
  "append_changelog",
  "render_card",
  "manage_agent",
  "ask_user",
  "manage_project_config",
  "web_search",
];

const MEMORY_TOOLS = ["memory_core_append", "memory_core_replace", "memory_delete", "memory_recall", "memory_save"];

const PROFILE = `---
name: Browser Agent
tools:
${WHITELISTED.map((tool) => `  - ${tool}`).join("\n")}
memory:
  enabled: true
---

Browser agent.`;

describe("TOOL_PLUGINS (browser mode)", () => {
  let host: AgentHost;
  let handle: OpenProjectHandle | undefined;
  let browser: BrowserStorage | undefined;

  afterEach(async () => {
    await handle?.fiber.dispose();
    await host.dispose();
    await browser?.destroy();
  });

  it("loads the shared tool plugins on OPFS + IndexedDB and runs the file, skill and memory tools", async () => {
    host = await createAgentHost();
    const rootName = `tool-plugins-smoke-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    browser = await createBrowserStorage(rootName);
    await browser.storage.fsPort.writeFile(".spherse/project.yaml", "id: browser-tools\nname: Browser\ncreated: 1\n");
    handle = await openProject(host.ctx, {
      projectRoot: `/${rootName}`,
      storage: browser.storage,
      plugins: [...TOOL_PLUGINS],
    });
    const agent = await handle.agents.create("browser-agent", PROFILE);
    const store = handle.agents.get(agent.id)!;
    void store.sessions;
    const scope = fakeScope(handle.agents.getProfile(agent.id)!);

    const featureTools = await collectFeatureTools(handle, scope);
    const saved = await toolByName(featureTools, "memory_save").execute("tc-5", { content: "remembered in the browser" }, undefined);
    expect(saved.content[0].text).toContain("Memory saved");

    await browser.ready();

    const sessionId = await handle.sessions.createSession(agent.id);
    const context = handle.sessions.getTurnContext(sessionId);

    expect(context.tools.map((tool) => tool.name)).toEqual([...WHITELISTED, ...MEMORY_TOOLS]);
    expect(context.systemPrompt).toContain("<skill-catalog>");
    expect(context.systemPrompt).toContain("<memory-guide>");

    const tools = await collectTools(handle, scope);

    await toolByName(tools, "write_file").execute("tc-1", { path: "notes/hello.txt", content: "hi from browser" }, undefined);
    const read = await toolByName(tools, "read_file").execute("tc-2", { path: "notes/hello.txt" }, undefined);
    expect(read.content[0].text).toBe("hi from browser");

    const search = await toolByName(tools, "search_content").execute("tc-3", { query: "browser" }, undefined);
    expect(search.details).toMatchObject({ matches: 1 });

    const skill = await toolByName(tools, "load_skill").execute("tc-4", { skill_name: "spherse-guide" }, undefined);
    expect(skill.content[0].text).toContain('<skill-content name="spherse-guide">');

    expect((await memoryService(handle).store(agent.id)).count()).toBe(1);

    const blocks = await collectBlocks(handle, scope);
    expect(blocks.map((block) => block.kind).sort()).toEqual(["memory-guide", "skill-catalog"]);
    expect(await browser.storage.fsPort.readFile("notes/hello.txt")).toBe("hi from browser");
  });
});
