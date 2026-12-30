import { afterEach, describe, expect, it, vi } from "vitest";
import type { Message, Model, Tool } from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  DEEPSEEK_TOOL_NAMES,
  deepseekToolsPlugin,
} from "../../../plugins/deepseek-tools/index.js";
import {
  DEEPSEEK_TOOLS_DECORATOR_PRIORITY,
  hideToolsWithoutKey,
} from "../../../plugins/deepseek-tools/decorator.js";
import { closeProject, openTempProject, type OpenedProject } from "../../helpers.js";
import { openHarness, toolNames, type Harness } from "../../host/plugins-helpers.js";
import { collectDecorators, collectTools, fakeScope, toolByName } from "../helpers.js";

type StreamContext = Parameters<StreamFn>[1];

const FAKE_MODEL = { id: "m", api: "anthropic-messages", provider: "anthropic" } as unknown as Model<"anthropic-messages">;

const ALL_TOOLS: Tool[] = [
  { name: "read_file", description: "", parameters: {} as never },
  { name: "web_search", description: "", parameters: {} as never },
  { name: "image_search", description: "", parameters: {} as never },
  { name: "fetch_url", description: "", parameters: {} as never },
  { name: "ocr_document", description: "", parameters: {} as never },
];

const contextWith = (tools: Tool[]): StreamContext =>
  ({
    messages: [
      { role: "system", content: "s", timestamp: 0, toolsAdded: tools },
      { role: "user", content: "hi", timestamp: 1 },
    ],
  }) as unknown as StreamContext;

const PROFILE = (tools: string[]) => `---
name: Researcher
tools:
${tools.map((tool) => `  - ${tool}`).join("\n")}
---

Researcher.`;

describe("deepseekToolsPlugin", () => {
  let opened: OpenedProject | undefined;
  let harness: Harness | undefined;

  afterEach(async () => {
    if (opened) await closeProject(opened);
    opened = undefined;
    await harness?.close();
    harness = undefined;
  });

  const boot = async (toolsInProfile: string[] = [...DEEPSEEK_TOOL_NAMES]) => {
    opened = await openTempProject({ existing: true, plugins: [deepseekToolsPlugin] });
    const profile = await opened.handle.agents.create("researcher", PROFILE(toolsInProfile));
    return { handle: opened.handle, host: opened.host, profile };
  };

  it("provides all four DeepSeek tools through agent/tools regardless of API key", async () => {
    const { handle, profile } = await boot();

    const tools = await collectTools(handle, fakeScope(profile));

    expect(tools.map((tool) => tool.name).sort()).toEqual([...DEEPSEEK_TOOL_NAMES].sort());
  });

  it("does not decorate when the profile whitelists none of the DeepSeek tools", async () => {
    const { handle, profile } = await boot(["read_file"]);

    const decorators = await collectDecorators(handle, fakeScope(profile));

    expect(decorators).toEqual([]);
  });

  it("pushes one stream decorator at priority 50 when any DeepSeek tool is whitelisted", async () => {
    const { handle, profile } = await boot(["fetch_url"]);

    const decorators = await collectDecorators(handle, fakeScope(profile));

    expect(decorators).toHaveLength(1);
    expect(decorators[0].priority).toBe(DEEPSEEK_TOOLS_DECORATOR_PRIORITY);
  });

  it("hides all DeepSeek tools without key and reveals them once configured", async () => {
    const { handle, host, profile } = await boot();
    const [decorator] = await collectDecorators(handle, fakeScope(profile));
    const base = vi.fn<StreamFn>();
    const wrapped = decorator.value(base);

    const seenBy = (spy: ReturnType<typeof vi.fn<StreamFn>>, call = 0) =>
      getCurrentTools(spy.mock.calls[call][1].messages).map((tool) => tool.name);

    wrapped(FAKE_MODEL, contextWith(ALL_TOOLS), undefined);
    expect(seenBy(base, 0)).toEqual(["read_file"]);

    host.models.configure({ providerKeys: { deepseek: "sk-live-12345678" }, customProviders: [] });
    wrapped(FAKE_MODEL, contextWith(ALL_TOOLS), undefined);
    expect(seenBy(base, 1)).toEqual([
      "read_file",
      "web_search",
      "image_search",
      "fetch_url",
      "ocr_document",
    ]);
  });

  it("keeps tools in the session turn context when whitelisted", async () => {
    harness = await openHarness({
      plugins: [deepseekToolsPlugin],
      profile: PROFILE(["web_search", "fetch_url", "image_search", "ocr_document"]),
    });
    const sessionId = await harness.sessions().createSession(harness.agentId);

    expect(toolNames(harness.sessions().getTurnContext(sessionId).tools)).toEqual([
      "web_search",
      "fetch_url",
      "image_search",
      "ocr_document",
    ]);

    const tools = await collectTools(
      harness.opened.handle,
      fakeScope(harness.opened.handle.agents.getProfile(harness.agentId)!),
    );
    await expect(
      toolByName(tools, "fetch_url").execute("tc-1", { url: "https://example.com" }, undefined as never),
    ).rejects.toThrow(/DeepSeek API Key/);
  });
});

describe("hideToolsWithoutKey", () => {
  it("handles system message not at index 0 without wiping non-DeepSeek tools", () => {
    const base = vi.fn<StreamFn>();
    const wrapped = hideToolsWithoutKey(base, () => false, DEEPSEEK_TOOL_NAMES);
    const messages: Message[] = [
      { role: "user", content: "prelude", timestamp: 0 },
      { role: "system", content: "s", timestamp: 1, toolsAdded: ALL_TOOLS },
      { role: "user", content: "hi", timestamp: 2 },
    ];

    wrapped(FAKE_MODEL, { messages } as unknown as StreamContext, undefined);

    const passed = base.mock.calls[0][1];
    expect(getCurrentTools(passed.messages).map((t) => t.name)).toEqual(["read_file"]);
  });

  it("passes through unchanged when no DeepSeek tools are present", () => {
    const base = vi.fn<StreamFn>();
    const wrapped = hideToolsWithoutKey(base, () => false, DEEPSEEK_TOOL_NAMES);
    const ctx = contextWith([ALL_TOOLS[0]]);

    wrapped(FAKE_MODEL, ctx, undefined);

    expect(base).toHaveBeenCalledWith(FAKE_MODEL, ctx, undefined);
  });
});
