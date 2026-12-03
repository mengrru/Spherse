import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createLoadSkillTool } from "../../../plugins/skill/tools/load-skill.js";
import { SkillStore } from "../../../store/skill.js";
import { NodeFsPort } from "../../../node/node-fs-port.js";
import { FileWriteMutex } from "../../../utils/file-write-mutex.js";
import { cleanupDir, createTempProject, writeFile } from "../../helpers.js";

const GLOBAL_SKILL = "---\nname: brainstorming\ndescription: Brainstorm ideas\n---\n\nDo creative brainstorming here.";
const AGENT_SKILL =
  "---\nname: brainstorming\ndescription: Agent-local brainstorming\n---\n\nAgent-local instructions.";

describe("createLoadSkillTool", () => {
  let projectRoot: string;
  let skillStore: SkillStore;

  const makeTool = (agentSkillStore?: SkillStore) => createLoadSkillTool(skillStore, agentSkillStore);

  beforeEach(async () => {
    projectRoot = await createTempProject();
    await writeFile(projectRoot, "skills/brainstorming/SKILL.md", GLOBAL_SKILL);
    skillStore = new SkillStore(new NodeFsPort(projectRoot), "skills", new FileWriteMutex());
  });

  afterEach(async () => {
    await cleanupDir(projectRoot);
  });

  it("loads an existing skill", async () => {
    const tool = makeTool();
    const result = await tool.execute("tc1", { skill_name: "brainstorming" }, undefined);
    expect(result.content[0].text).toContain('<skill-content name="brainstorming">');
    expect(result.content[0].text).toContain("Do creative brainstorming here.");
    expect(result.details).toEqual({ name: "brainstorming" });
  });

  it("returns error for non-existent skill", async () => {
    const tool = makeTool();
    const result = await tool.execute("tc1", { skill_name: "missing" }, undefined);
    expect(result.content[0].text).toContain('skill "missing" not found');
    expect(result.details).toBeUndefined();
  });

  it("returns error for skill without SKILL.md", async () => {
    await writeFile(projectRoot, "skills/empty-dir/placeholder.txt", "");
    const tool = makeTool();
    const result = await tool.execute("tc1", { skill_name: "empty-dir" }, undefined);
    expect(result.content[0].text).toContain("not found");
  });

  it("appends a manifest of project-relative companion paths for a skill with files", async () => {
    await writeFile(projectRoot, "skills/brainstorming/references/foo.md", "# Foo\n\nFoo content.");
    await writeFile(projectRoot, "skills/brainstorming/scripts/helper.js", "console.log('hi');");

    const tool = makeTool();
    const result = await tool.execute("tc1", { skill_name: "brainstorming" }, undefined);
    const text = result.content[0].text;
    expect(text).toContain("## Skill Files");
    expect(text).toContain("- skills/brainstorming/references/foo.md");
    expect(text).toContain("- skills/brainstorming/scripts/helper.js");
    expect(text).toContain("read_file tool");
  });

  it("does not append manifest for project skill without companion files", async () => {
    const tool = makeTool();
    const result = await tool.execute("tc1", { skill_name: "brainstorming" }, undefined);
    expect(result.content[0].text).not.toContain("## Skill Files");
  });

  describe("agent-level skill priority", () => {
    let agentRoot: string;
    let agentSkillStore: SkillStore;

    beforeEach(async () => {
      agentRoot = await createTempProject();
      await writeFile(agentRoot, "skills/brainstorming/SKILL.md", AGENT_SKILL);
      await writeFile(
        agentRoot,
        "skills/agent-only/SKILL.md",
        "---\nname: agent-only\ndescription: Only in agent\n---\n\nAgent-only skill content.",
      );
      agentSkillStore = new SkillStore(new NodeFsPort(agentRoot), "skills", new FileWriteMutex());
    });

    afterEach(async () => {
      await cleanupDir(agentRoot);
    });

    it("prefers agent-level skill over global when names collide", async () => {
      const result = await makeTool(agentSkillStore).execute("tc1", { skill_name: "brainstorming" }, undefined);
      expect(result.content[0].text).toContain("Agent-local instructions.");
      expect(result.content[0].text).not.toContain("Do creative brainstorming here.");
    });

    it("falls back to global skill when not present at agent level", async () => {
      await writeFile(projectRoot, "skills/global-only/SKILL.md", "---\nname: global-only\ndescription: Only global\n---\n\nGlobal-only skill content.");
      const result = await makeTool(agentSkillStore).execute("tc1", { skill_name: "global-only" }, undefined);
      expect(result.content[0].text).toContain("Global-only skill content.");
    });

    it("loads an agent-level skill that does not exist globally", async () => {
      const result = await makeTool(agentSkillStore).execute("tc1", { skill_name: "agent-only" }, undefined);
      expect(result.content[0].text).toContain("Agent-only skill content.");
      expect(result.details).toEqual({ name: "agent-only" });
    });

    it("returns error when skill missing from both levels", async () => {
      const result = await makeTool(agentSkillStore).execute("tc1", { skill_name: "missing" }, undefined);
      expect(result.content[0].text).toContain('skill "missing" not found');
    });
  });
});
