import { afterEach, describe, expect, it } from "vitest";
import { getCurrentTools } from "@earendil-works/pi-ai";
import type { Component, Context as Ctx } from "../../cordis.js";
import { TOOL_PLUGINS } from "../../plugins/group-tools.js";
import { memoryService } from "./memory/memory-helpers.js";
import { closeProject, openTempProject, type OpenedProject } from "../helpers.js";
import { assistantMessage } from "../host/sessions-helpers.js";
import { openHarness, pluginOf, toolNames, type Harness } from "../host/plugins-helpers.js";
import { collectTools, fakeScope } from "./helpers.js";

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
  "render_card",
  "manage_agent",
  "ask_user",
  "manage_project_config",
  "web_search",
  "image_search",
  "fetch_url",
  "ocr_document",
];

const MEMORY_TOOLS = ["memory_core_append", "memory_core_replace", "memory_delete", "memory_recall", "memory_save"];

const EVERYTHING = `---
name: Omni
tools:
${WHITELISTED.map((tool) => `  - ${tool}`).join("\n")}
memory:
  enabled: true
timePerception:
  enabled: true
  epochMs: 0
  startMs: 0
  flowRate: 1
---

You do everything.`;

const thirdPartyBlock: Component = pluginOf("third-party", (ctx: Ctx) => {
  ctx.on("agent/context-blocks", (_scope, blocks) => {
    blocks.push({ kind: "third-party", render: () => "<third-party />" });
  });
});

const pluginName = (plugin: Component): string | undefined => ("name" in plugin ? plugin.name : undefined);

const positions = (prompt: string, markers: string[]) => markers.map((marker) => prompt.indexOf(marker));

describe("TOOL_PLUGINS", () => {
  let opened: OpenedProject | undefined;
  let harness: Harness | undefined;

  afterEach(async () => {
    if (opened) await closeProject(opened);
    opened = undefined;
    await harness?.close();
    harness = undefined;
  });

  it("lists the ten shared-layer tool plugins, run_command excluded", () => {
    expect(TOOL_PLUGINS.map(pluginName)).toEqual([
      "fs",
      "skill",
      "render",
      "agent-mgmt",
      "interaction",
      "project-config",
      "deepseek-tools",
      "attachments",
      "time-perception",
      "memory",
    ]);
    for (const plugin of TOOL_PLUGINS) {
      expect(typeof (plugin as { apply?: unknown }).apply, pluginName(plugin)).toBe("function");
    }
  });

  it("contributes the full shared tool set to a probe scope", async () => {
    opened = await openTempProject({ existing: true, plugins: [...TOOL_PLUGINS] });
    const profile = await opened.handle.agents.create("omni", EVERYTHING);

    const tools = await collectTools(opened.handle, fakeScope(profile));

    expect(tools.map((tool) => tool.name).sort()).toEqual([...WHITELISTED].sort());
  });

  it("mounts whitelisted tools in whitelist order and memory feature tools after them in one session", async () => {
    harness = await openHarness({ plugins: [...TOOL_PLUGINS], profile: EVERYTHING });
    const sessionId = await harness.sessions().createSession(harness.agentId);

    expect(toolNames(harness.sessions().getTurnContext(sessionId).tools)).toEqual([...WHITELISTED, ...MEMORY_TOOLS]);
  });

  it("yields the same tools and prompt for every plugin order, with built-in blocks in priority order", async () => {
    const base = [...TOOL_PLUGINS];
    const orders = [
      [...base, thirdPartyBlock],
      [thirdPartyBlock, ...[...base].reverse()],
      [...base.slice(5), ...base.slice(0, 5), thirdPartyBlock],
    ];
    const snapshots: unknown[] = [];
    const markers = [
      "<session-context>",
      "<skill-catalog>",
      "time-perception: enabled",
      "<memory-guide>",
      "<memory-core>",
      "<third-party />",
    ];

    for (const order of orders) {
      const h = await openHarness({ plugins: order, profile: EVERYTHING });
      try {
        await (await memoryService(h.opened.handle).store(h.agentId)).saveCore("core fact");
        const sessionId = await h.sessions().createSession(h.agentId);
        const context = h.sessions().getTurnContext(sessionId);
        const prompt = context.systemPrompt.replaceAll(sessionId, "<session-id>").replace(/agent-slug: .*/, "agent-slug: <agent-slug>");
        const found = positions(prompt, markers);

        expect(toolNames(context.tools)).toEqual([...WHITELISTED, ...MEMORY_TOOLS]);
        expect(found.every((index) => index >= 0)).toBe(true);
        expect(found).toEqual([...found].sort((left, right) => left - right));
        snapshots.push(prompt);
      } finally {
        await h.close();
      }
    }

    expect(snapshots[1]).toBe(snapshots[0]);
    expect(snapshots[2]).toBe(snapshots[0]);
  });

  it("layers time perception outside deepseek-tools hiding on the wire", async () => {
    harness = await openHarness({ plugins: [...TOOL_PLUGINS], profile: EVERYTHING });
    const h = harness;
    const stream = h.stubs.scripted([assistantMessage("ok")]);
    const sessionId = await h.sessions().createSession(h.agentId);

    await h.sessions().sendMessage(sessionId, "what time is it?", [], () => {});

    const wire = stream.calls()[0];
    const wireUser = wire.messages.find((message) => (message as { role?: string }).role === "user") as { content: Array<{ text?: string }> };
    expect(wireUser.content[0].text).toMatch(/^<time>[^<]+<\/time> what time is it\?$/);
    const firstNames = getCurrentTools(wire.messages as Parameters<typeof getCurrentTools>[0]).map((tool) => tool.name);
    for (const hidden of ["web_search", "image_search", "fetch_url", "ocr_document"]) {
      expect(firstNames).not.toContain(hidden);
    }

    h.opened.host.models.configure({ providerKeys: { deepseek: "sk-1" }, customProviders: [] });
    await h.sessions().sendMessage(sessionId, "again?", [], () => {});

    const second = stream.calls()[1];
    const secondNames = getCurrentTools(second.messages as Parameters<typeof getCurrentTools>[0]).map((tool) => tool.name);
    for (const visible of ["web_search", "image_search", "fetch_url", "ocr_document"]) {
      expect(secondNames).toContain(visible);
    }
  });
});
