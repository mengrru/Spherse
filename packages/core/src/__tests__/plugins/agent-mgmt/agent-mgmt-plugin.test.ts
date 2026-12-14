import { afterEach, describe, expect, it } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Component, Context as Ctx } from "../../../cordis.js";
import { agentMgmtPlugin } from "../../../plugins/agent-mgmt/index.js";
import { closeProject, openTempProject, type OpenedProject, firstText } from "../../helpers.js";
import { assistantMessage, toolCallMessage } from "../../host/sessions-helpers.js";
import { fakeTool, openHarness, pluginOf, texts, toolNames, type Harness } from "../../host/plugins-helpers.js";
import { collectTools, fakeScope, rejected, toolByName } from "../helpers.js";

const PROFILE = `---
name: Manager
tools:
  - manage_agent
---

You manage agents.`;

const readFilePlugin: Component = pluginOf("read-file-tool", (ctx: Ctx) => {
  ctx.on("agent/tools", (_scope, tools) => {
    tools.push(fakeTool("read_file"));
  });
});

describe("agentMgmtPlugin", () => {
  let opened: OpenedProject | undefined;
  let harness: Harness | undefined;

  afterEach(async () => {
    if (opened) await closeProject(opened);
    opened = undefined;
    await harness?.close();
    harness = undefined;
  });

  const boot = async (plugins: Component[] = [agentMgmtPlugin]) => {
    opened = await openTempProject({ existing: true, plugins });
    const profile = await opened.handle.agents.create("manager", PROFILE);
    return { handle: opened.handle, profile };
  };

  it("contributes manage_agent through agent/tools and mounts it in a session", async () => {
    const { handle, profile } = await boot();
    const tools = await collectTools(handle, fakeScope(profile));
    const sessionId = await handle.sessions.createSession(profile.id);

    expect(tools.map((tool) => tool.name)).toEqual(["manage_agent"]);
    expect(toolNames(handle.sessions.getTurnContext(sessionId).tools)).toEqual(["manage_agent"]);
  });

  it("asks scope.approval before a write action and creates nothing when declined", async () => {
    const { handle, profile } = await boot();
    const approval = rejected("nope");
    const tool = toolByName(await collectTools(handle, fakeScope(profile, { approval })), "manage_agent");

    const result = await tool.execute("tc-1", { action: "create", name: "Ev", system_prompt: "p" }, undefined);

    expect(approval.request).toHaveBeenCalledTimes(1);
    expect(approval.request.mock.calls[0][0]).toMatchObject({ toolCallId: "tc-1", toolName: "manage_agent", args: { action: "create" } });
    expect(texts(result.content)).toBe("Execution rejected by user: nope.");
    expect(result.details).toEqual({ rejected: true, reason: "nope" });
    expect(handle.agents.list().map((agent) => agent.name)).toEqual(["Manager"]);
  });

  it("does not ask scope.approval for read actions", async () => {
    const { handle, profile } = await boot();
    const approval = rejected("nope");
    const tool = toolByName(await collectTools(handle, fakeScope(profile, { approval })), "manage_agent");

    const listed = await tool.execute("tc-1", { action: "list" }, undefined);
    const got = await tool.execute("tc-2", { action: "get" }, undefined);

    expect(approval.request).not.toHaveBeenCalled();
    expect(firstText(listed)).toContain("Manager");
    expect(got.details).toMatchObject({ agentId: profile.id, action: "get" });
  });

  it("runs the write action through the agents service once approved", async () => {
    const { handle, profile } = await boot();
    const tool = toolByName(await collectTools(handle, fakeScope(profile)), "manage_agent");

    const result = await tool.execute("tc-1", { action: "create", name: "Reviewer", system_prompt: "Review." }, undefined);

    expect(result.details.error).toBeUndefined();
    expect(handle.agents.get(result.details.agentId!)!.getProfile()).toMatchObject({ name: "Reviewer", systemPrompt: "Review." });

    const updated = await tool.execute("tc-2", { action: "update", agent_id: profile.id, name: "Renamed" }, undefined);
    expect(updated.details.error).toBeUndefined();
    expect(handle.agents.getProfile(profile.id)!.name).toBe("Renamed");
  });

  it("validates tool names against scope.toolNames() at call time", async () => {
    const { handle, profile } = await boot([agentMgmtPlugin, readFilePlugin]);
    let names: readonly string[] = [];
    const tool = toolByName(await collectTools(handle, fakeScope(profile, { toolNames: () => names })), "manage_agent");

    const unknown = await tool.execute("tc-1", { action: "create", name: "X", system_prompt: "y", tools: ["read_file"] }, undefined);
    expect(unknown.details.error).toBe(true);
    expect(firstText(unknown)).toBe("Error: unknown tool name(s): read_file. Known tools: ");

    names = ["manage_agent", "read_file"];
    const known = await tool.execute("tc-2", { action: "create", name: "X", system_prompt: "y", tools: ["read_file"] }, undefined);
    expect(known.details.error).toBeUndefined();
    expect(handle.agents.get(known.details.agentId!)!.getProfile().tools).toEqual(["read_file"]);
  });

  it("validates tool names against the agent/tools catalog of an assembled session", async () => {
    harness = await openHarness({ plugins: [agentMgmtPlugin, readFilePlugin], profile: PROFILE });
    const h = harness;
    h.stubs.scripted([
      toolCallMessage([
        { id: "tc-1", name: "manage_agent", arguments: { action: "create", name: "X", system_prompt: "y", tools: ["nope"] } },
      ]),
      toolCallMessage([
        { id: "tc-2", name: "manage_agent", arguments: { action: "create", name: "Y", system_prompt: "y", tools: ["read_file"] } },
      ]),
      assistantMessage("done"),
    ]);
    const sessionId = await h.sessions().createSession(h.agentId);
    const approved: string[] = [];

    await h.sessions().sendMessage(sessionId, "hi", [], (event) => {
      if (event.type === "control_request") {
        approved.push((event as { toolName: string }).toolName);
        h.sessions().resolveControlRequest(sessionId, (event as { requestId: string }).requestId, { approved: true });
      }
    });

    const history = (await h.sessions().getSessionHistory(h.agentId, sessionId)) as AgentMessage[];
    const results = history.filter((message) => message.role === "toolResult");
    expect(approved).toEqual(["manage_agent", "manage_agent"]);
    expect(texts(results[0].content)).toContain("unknown tool name(s): nope. Known tools: manage_agent, read_file");
    expect(texts(results[1].content)).toContain(`Agent "Y" created`);
    expect(h.opened.handle.agents.list().map((agent) => agent.name).sort()).toEqual(["Manager", "Y"]);
  });
});
