import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Component, Context as Ctx } from "../../../cordis.js";
import { skillPlugin } from "../../../plugins/skill/index.js";
import { closeProject, openTempProject, type OpenedProject, firstText } from "../../helpers.js";
import { agentStore } from "../../host/sessions-helpers.js";
import { pluginOf, toolNames } from "../../host/plugins-helpers.js";
import { blockKinds, collectBlocks, collectTools, fakeScope, toolByName } from "../helpers.js";

const PROFILE = `---
name: Skilled
tools:
  - load_skill
---

You use skills.`;

const SHARED_SKILL = (description: string) =>
  `---\nname: spherse-guide\ndescription: ${description}\n---\n\n${description} body.`;
const LOCAL_SKILL = `---\nname: local-skill\ndescription: Only on disk\n---\n\nLocal instructions.`;

const thirdPartyBlock: Component = pluginOf("third-party", (ctx: Ctx) => {
  ctx.on("agent/context-blocks", (_scope, blocks) => {
    blocks.push({ kind: "third-party", render: () => "<third-party />" });
  });
});

describe("skillPlugin", () => {
  let opened: OpenedProject | undefined;

  afterEach(async () => {
    if (opened) await closeProject(opened);
    opened = undefined;
  });

  const boot = async (plugins: Component[] = [skillPlugin]) => {
    opened = await openTempProject({ existing: true, plugins });
    const profile = await opened.handle.agents.create("skilled", PROFILE);
    return { handle: opened.handle, root: opened.root, profile };
  };

  const write = (root: string, relativePath: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, relativePath)), { recursive: true });
    fs.writeFileSync(path.join(root, relativePath), content);
  };

  const catalogText = async (handle: OpenedProject["handle"], profileId: string) => {
    const scope = fakeScope((await handle.agents.getProfile(profileId))!);
    const blocks = await collectBlocks(handle, scope);
    const catalog = blocks.find((block) => block.kind === "skill-catalog");
    return { blocks, catalog, text: catalog?.render() ?? "" };
  };

  it("contributes load_skill through agent/tools", async () => {
    const { handle, profile } = await boot();
    const tools = await collectTools(handle, fakeScope(profile));

    expect(tools.map((tool) => tool.name)).toEqual(["load_skill"]);
  });

  it("contributes the skill-catalog block at priority 300 and nothing else", async () => {
    const { handle, profile } = await boot();

    const { blocks, catalog, text } = await catalogText(handle, profile.id);

    expect(blockKinds(blocks)).toEqual(["skill-catalog"]);
    expect(catalog?.priority).toBe(300);
    expect(text).toContain("<skill-catalog>");
    expect(text).toContain(`<skill-item name="spherse-guide"`);
  });

  it("merges skills by name: agent-level beats .spherse/skills, which beats .agents/skills, which beats builtin", async () => {
    const { handle, root, profile } = await boot();
    const builtin = await catalogText(handle, profile.id);
    expect(builtin.text.match(/name="spherse-guide"/g)).toHaveLength(1);
    expect(builtin.text).not.toContain("beats");

    write(root, ".agents/skills/spherse-guide/SKILL.md", SHARED_SKILL("agents-dir beats builtin"));
    const agentsDir = await catalogText(handle, profile.id);
    expect(agentsDir.text.match(/name="spherse-guide"/g)).toHaveLength(1);
    expect(agentsDir.text).toContain("agents-dir beats builtin");

    write(root, ".spherse/skills/spherse-guide/SKILL.md", SHARED_SKILL("project beats agents-dir"));
    write(root, ".spherse/skills/local-skill/SKILL.md", LOCAL_SKILL);
    const project = await catalogText(handle, profile.id);
    expect(project.text.match(/name="spherse-guide"/g)).toHaveLength(1);
    expect(project.text).toContain("project beats agents-dir");
    expect(project.text).not.toContain("agents-dir beats builtin");
    expect(project.text).toContain(`<skill-item name="local-skill"`);

    const relAgentDir = agentStore(opened!, profile.id).getRelAgentDir();
    write(root, path.join(relAgentDir, "skills", "spherse-guide", "SKILL.md"), SHARED_SKILL("agent beats project"));
    const agent = await catalogText(handle, profile.id);
    expect(agent.text.match(/name="spherse-guide"/g)).toHaveLength(1);
    expect(agent.text).toContain("agent beats project");
    expect(agent.text).toContain(`<skill-item name="local-skill"`);
  });

  it("renders between the built-in prompt bands and default-priority blocks in an assembled session", async () => {
    const { handle, profile } = await boot([skillPlugin, thirdPartyBlock]);
    const sessionId = await handle.sessions.createSession(profile.id);
    const prompt = handle.sessions.getTurnContext(sessionId).systemPrompt;

    expect(toolNames(handle.sessions.getTurnContext(sessionId).tools)).toEqual(["load_skill"]);
    expect(prompt.indexOf("<session-context>")).toBeLessThan(prompt.indexOf("<skill-catalog>"));
    expect(prompt.indexOf("<skill-catalog>")).toBeLessThan(prompt.indexOf("<third-party />"));
  });

  it("load_skill prefers the agent-level skill over the project-level one", async () => {
    const { handle, root, profile } = await boot();
    write(root, ".spherse/skills/local-skill/SKILL.md", LOCAL_SKILL);
    write(
      root,
      path.join(agentStore(opened!, profile.id).getRelAgentDir(), "skills", "local-skill", "SKILL.md"),
      `---\nname: local-skill\ndescription: Agent-local\n---\n\nAgent-local instructions.`,
    );
    const tools = await collectTools(handle, fakeScope(profile));

    const result = await toolByName(tools, "load_skill").execute("tc-1", { skill_name: "local-skill" }, undefined);

    expect(firstText(result)).toContain("Agent-local instructions.");
    expect(firstText(result)).not.toContain("Local instructions.");
  });
});
