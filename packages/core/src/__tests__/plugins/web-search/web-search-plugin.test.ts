import { afterEach, describe, expect, it, vi } from "vitest";
import { getCurrentTools, normalizeContext, type Tool } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { webSearchPlugin } from "../../../plugins/web-search/index.js";
import { WEB_SEARCH_TOOL_NAME } from "../../../plugins/web-search/tools/web-search.js";
import { hideWebSearchWithoutKey } from "../../../plugins/web-search/decorator.js";
import type { ModelsService } from "../../../services/models/models-service.js";
import { closeProject, openTempProject, type OpenedProject } from "../../helpers.js";
import { assistantMessage, rawService } from "../../host/sessions-helpers.js";
import { openHarness, toolNames, type Harness } from "../../host/plugins-helpers.js";
import { collectDecorators, collectTools, fakeScope, toolByName } from "../helpers.js";

const PROFILE = (tools: string[]) => `---
name: Searcher
tools:
${tools.map((tool) => `  - ${tool}`).join("\n")}
---

You search.`;

const tools: Tool[] = [
  { name: "read_file", description: "", parameters: {} as never },
  { name: WEB_SEARCH_TOOL_NAME, description: "", parameters: {} as never },
];

function contextWith(list: Tool[]) {
  return normalizeContext({ systemPrompt: "sys", tools: list, messages: [] });
}

function seenBy(base: { mock: { calls: unknown[][] } }, call = 0): string[] {
  const ctx = base.mock.calls[call][1] as { messages: Parameters<typeof getCurrentTools>[0] };
  return getCurrentTools(ctx.messages).map((tool) => tool.name);
}

describe("webSearchPlugin", () => {
  let opened: OpenedProject | undefined;
  let harness: Harness | undefined;

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (opened) await closeProject(opened);
    opened = undefined;
    await harness?.close();
    harness = undefined;
  });

  const boot = async (toolsInProfile: string[] = ["web_search"]) => {
    opened = await openTempProject({ existing: true, plugins: [webSearchPlugin] });
    const profile = await opened.handle.agents.create("searcher", PROFILE(toolsInProfile));
    const models = rawService(opened.host.models) as ModelsService;
    return { handle: opened.handle, profile, models };
  };

  it("provides the web_search tool through agent/tools regardless of the key", async () => {
    const { handle, profile } = await boot();

    const tools = await collectTools(handle, fakeScope(profile));

    expect(tools.map((tool) => tool.name)).toEqual(["web_search"]);
  });

  it("does not decorate when the profile does not whitelist web_search", async () => {
    const { handle, profile, models } = await boot(["read_file"]);
    models.configure({ providerKeys: { deepseek: "sk-1" }, customProviders: [] });

    expect(await collectDecorators(handle, fakeScope(profile))).toEqual([]);
  });

  it("pushes one stream decorator at priority 50 when web_search is whitelisted", async () => {
    const { handle, profile } = await boot();

    const decorators = await collectDecorators(handle, fakeScope(profile));

    expect(decorators).toHaveLength(1);
    expect(decorators[0].priority).toBe(50);
    expect(typeof decorators[0].value).toBe("function");
  });

  it("hides web_search from the outbound request while the DeepSeek key is missing, keeping it executable", async () => {
    const { handle, profile } = await boot();
    const base = vi.fn((() => undefined) as unknown as StreamFn);
    const { value: decorate } = (await collectDecorators(handle, fakeScope(profile)))[0];

    void decorate(base)({} as never, contextWith(tools), undefined);

    expect(seenBy(base)).toEqual(["read_file"]);
    expect(tools).toHaveLength(2);
  });

  it("keeps web_search in the request once the key is configured on ctx.models", async () => {
    const { handle, profile, models } = await boot();
    models.configure({ providerKeys: { deepseek: " sk-1 " }, customProviders: [] });
    const base = vi.fn((() => undefined) as unknown as StreamFn);
    const { value: decorate } = (await collectDecorators(handle, fakeScope(profile)))[0];

    void decorate(base)({} as never, contextWith(tools), undefined);

    expect(seenBy(base)).toEqual(["read_file", "web_search"]);
  });

  it("re-evaluates the key on every request", async () => {
    const { handle, profile, models } = await boot();
    const base = vi.fn((() => undefined) as unknown as StreamFn);
    const { value: decorate } = (await collectDecorators(handle, fakeScope(profile)))[0];
    const stream = decorate(base);

    void stream({} as never, contextWith(tools), undefined);
    models.configure({ providerKeys: { deepseek: "sk-2" }, customProviders: [] });
    void stream({} as never, contextWith(tools), undefined);
    models.configure({ providerKeys: { deepseek: "   " }, customProviders: [] });
    void stream({} as never, contextWith(tools), undefined);

    expect(seenBy(base, 0)).toEqual(["read_file"]);
    expect(seenBy(base, 1)).toEqual(["read_file", "web_search"]);
    expect(seenBy(base, 2)).toEqual(["read_file"]);
  });

  it("passes the configured key, trimmed, to the DeepSeek request", async () => {
    const { handle, profile, models } = await boot();
    models.configure({ providerKeys: { deepseek: " sk-abc\n" }, customProviders: [] });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ content: [{ type: "text", text: "found it" }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const tool = toolByName(await collectTools(handle, fakeScope(profile)), "web_search");

    const result = await tool.execute("tc1", { query: "node lts" }, undefined);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.deepseek.com/anthropic/v1/messages");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("sk-abc");
    expect(text(result)).toContain("found it");
  });

  it("fails the tool call with the settings hint when no key reached ctx.models", async () => {
    const { handle, profile } = await boot();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const tool = toolByName(await collectTools(handle, fakeScope(profile)), "web_search");

    await expect(tool.execute("tc1", { query: "node lts" }, undefined)).rejects.toThrow(/DeepSeek API Key/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stays inside the model's toolset in an assembled session while the wire hides it", async () => {
    harness = await openHarness({ plugins: [webSearchPlugin], profile: PROFILE(["web_search"]) });
    const h = harness;
    const stream = h.stubs.scripted([assistantMessage("ok")]);
    const sessionId = await h.sessions().createSession(h.agentId);

    await h.sessions().sendMessage(sessionId, "hi", [], () => {});

    expect(toolNames(h.sessions().getTurnContext(sessionId).tools)).toEqual(["web_search"]);
    expect(getCurrentTools(stream.calls()[0].messages as Parameters<typeof getCurrentTools>[0])).toEqual([]);
  });
});

describe("hideWebSearchWithoutKey", () => {
  const base = () => vi.fn((() => undefined) as unknown as StreamFn);

  it("passes the context through untouched when a key is configured", () => {
    const inner = base();
    const context = contextWith(tools);

    hideWebSearchWithoutKey(inner, () => true)({} as never, context, undefined);

    expect(inner).toHaveBeenCalledWith({}, context, undefined);
  });

  it("passes the context through untouched when web_search is not in the toolset", () => {
    const inner = base();
    const context = contextWith([tools[0]]);

    hideWebSearchWithoutKey(inner, () => false)({} as never, context, undefined);

    expect(inner).toHaveBeenCalledWith({}, context, undefined);
  });

  it("sends a rewritten context whose tool list no longer carries web_search", () => {
    const inner = base();
    const context = contextWith(tools);

    hideWebSearchWithoutKey(inner, () => false)({} as never, context, undefined);

    const sent = inner.mock.calls[0][1] as { messages: unknown[] };
    expect(sent).not.toBe(context);
    expect(sent.messages).toHaveLength(context.messages.length);
    expect(getCurrentTools(sent.messages as Parameters<typeof getCurrentTools>[0])).toEqual([tools[0]]);
  });
});

function text(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content.map((block) => block.text ?? "").join("");
}
