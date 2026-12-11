import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { parseFrontmatter } from "../../../utils/frontmatter.js";
import { createManageAgentTool, isManageAgentWriteAction } from "../../../plugins/agent-mgmt/tools/manage-agent.js";
import { closeProject, openTempProject, type OpenedProject } from "../../helpers.js";

const KNOWN_TOOLS = { names: ["read_file", "write_file", "manage_agent"] };

const EXISTING_PROFILE = `---
name: World Builder
alias: WB
model: gemini-2.5-pro
tools:
  - read_file
custom_field: keep-me
---

You are a world building assistant.`;

const PROFILE_WITH_TP_OFF = `---
name: Time Keeper
timePerception:
  enabled: false
  epochMs: 1704067200000
  startMs: 1704067200000
  flowRate: 60
  timeZone: Asia/Shanghai
---

You keep time.`;

const PROFILE_WITH_TP_ON = `---
name: Time Keeper
timePerception:
  enabled: true
  epochMs: 1704067200000
  startMs: 1704067200000
  flowRate: 60
---

You keep time.`;

describe("createManageAgentTool", () => {
  let opened: OpenedProject;

  beforeEach(async () => {
    opened = await openTempProject({ existing: true });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await closeProject(opened);
  });

  const agents = () => opened.handle.agents;

  function makeTool(currentAgentId?: string) {
    return createManageAgentTool(agents(), KNOWN_TOOLS, currentAgentId);
  }

  async function seedAgent() {
    return agents().create(undefined, EXISTING_PROFILE);
  }

  async function seedProfileContent(content: string) {
    return agents().create(undefined, content);
  }

  async function readFrontmatter(agentId: string): Promise<Record<string, unknown>> {
    const raw = await agents().getRawContent(agentId);
    return parseFrontmatter(raw ?? "").data;
  }

  it("lists agents", async () => {
    const profile = await seedAgent();
    const result = await makeTool().execute("tc", { action: "list" }, undefined);
    expect(result.content[0].text).toContain(profile.id);
    expect(result.content[0].text).toContain("World Builder");
  });

  it("reports an empty project", async () => {
    const result = await makeTool().execute("tc", { action: "list" }, undefined);
    expect(result.content[0].text).toContain("No agents");
  });

  it("gets a single agent including its system prompt", async () => {
    const profile = await seedAgent();
    const result = await makeTool().execute(
      "tc",
      { action: "get", agent_id: profile.id },
      undefined,
    );
    expect(result.content[0].text).toContain("world building assistant");
    expect(result.details).toMatchObject({ agentId: profile.id });
  });

  it("falls back to the current agent id for get", async () => {
    const profile = await seedAgent();
    const result = await makeTool(profile.id).execute("tc", { action: "get" }, undefined);
    expect(result.details).toMatchObject({ agentId: profile.id });
  });

  it("creates an agent with a generated id and slug", async () => {
    const result = await makeTool().execute(
      "tc",
      {
        action: "create",
        name: "Chapter Reviewer",
        system_prompt: "Review chapters.",
        alias: "CR",
        tools: ["read_file", "read_file"],
        context: ["notes/outline.md"],
        quick_links: ["world/characters.md"],
      },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    const agentId = result.details.agentId!;
    const profile = agents().get(agentId)!.getProfile();
    expect(profile.name).toBe("Chapter Reviewer");
    expect(profile.alias).toBe("CR");
    expect(profile.tools).toEqual(["read_file"]);
    expect(profile.context).toEqual(["notes/outline.md"]);
    expect(profile.quickLinks).toEqual(["world/characters.md"]);
    expect(profile.systemPrompt).toBe("Review chapters.");
    expect(profile.slug).toMatch(/^chapter-reviewer-[0-9a-f]{6}$/);
  });

  it("ignores an LLM-supplied id and derives the slug from the name", async () => {
    const result = await makeTool().execute(
      "tc",
      { action: "create", name: "世界观 助手", system_prompt: "帮忙设定世界观。" },
      undefined,
    );
    const profile = agents().get(result.details.agentId!)!.getProfile();
    expect(profile.id).not.toBe("世界观 助手");
    expect(profile.slug.startsWith("世界观-助手-")).toBe(true);
  });

  it("rejects create without name or system prompt", async () => {
    const noName = await makeTool().execute(
      "tc",
      { action: "create", system_prompt: "x" },
      undefined,
    );
    expect(noName.details.error).toBe(true);
    const noPrompt = await makeTool().execute(
      "tc",
      { action: "create", name: "X" },
      undefined,
    );
    expect(noPrompt.details.error).toBe(true);
  });

  it("rejects unknown tool names", async () => {
    const result = await makeTool().execute(
      "tc",
      { action: "create", name: "X", system_prompt: "y", tools: ["nope"] },
      undefined,
    );
    expect(result.details.error).toBe(true);
    expect(result.content[0].text).toContain("unknown tool name");
  });

  it("reads the known tool names lazily so a scope-resolved catalog is honored", async () => {
    let names: readonly string[] = [];
    const tool = createManageAgentTool(agents(), { get names() { return names; } });
    const before = await tool.execute(
      "tc",
      { action: "create", name: "X", system_prompt: "y", tools: ["later_tool"] },
      undefined,
    );
    expect(before.details.error).toBe(true);
    names = ["later_tool"];
    const after = await tool.execute(
      "tc",
      { action: "create", name: "Y", system_prompt: "y", tools: ["later_tool"] },
      undefined,
    );
    expect(after.details.error).toBeUndefined();
    expect(agents().get(after.details.agentId!)!.getProfile().tools).toEqual(["later_tool"]);
  });

  it("patches only the supplied fields on update and keeps id/slug/extra frontmatter", async () => {
    const profile = await seedAgent();
    const result = await makeTool().execute(
      "tc",
      { action: "update", agent_id: profile.id, name: "Renamed", tools: ["write_file"] },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    const updated = agents().get(profile.id)!.getProfile();
    expect(updated.id).toBe(profile.id);
    expect(updated.slug).toBe(profile.slug);
    expect(updated.name).toBe("Renamed");
    expect(updated.alias).toBe("WB");
    expect(updated.model).toBe("gemini-2.5-pro");
    expect(updated.tools).toEqual(["write_file"]);
    expect(updated.systemPrompt).toBe("You are a world building assistant.");
    const raw = await agents().getRawContent(profile.id);
    expect(parseFrontmatter(raw ?? "").data.custom_field).toBe("keep-me");
  });

  it("clears optional fields when given an empty string", async () => {
    const profile = await seedAgent();
    await makeTool().execute(
      "tc",
      { action: "update", agent_id: profile.id, alias: "", model: "" },
      undefined,
    );
    const updated = agents().get(profile.id)!.getProfile();
    expect(updated.alias).toBeUndefined();
    expect(updated.model).toBeUndefined();
  });

  it("replaces quick links on update and clears them with an empty array", async () => {
    const profile = await seedProfileContent(
      `---\nname: World Builder\nquickLinks:\n  - notes/a.md\n  - notes/b.md\n---\n\nYou are a world building assistant.`,
    );
    await makeTool().execute(
      "tc",
      { action: "update", agent_id: profile.id, quick_links: ["world/characters.md"] },
      undefined,
    );
    expect(agents().get(profile.id)!.getProfile().quickLinks).toEqual(["world/characters.md"]);

    await makeTool().execute(
      "tc",
      { action: "update", agent_id: profile.id, quick_links: [] },
      undefined,
    );
    expect(agents().get(profile.id)!.getProfile().quickLinks).toBeUndefined();
    expect((await readFrontmatter(profile.id)).quickLinks).toBeUndefined();
  });

  it("keeps quick links untouched on update when the param is omitted", async () => {
    const profile = await seedProfileContent(
      `---\nname: World Builder\nquickLinks:\n  - notes/a.md\n---\n\nYou are a world building assistant.`,
    );
    await makeTool().execute(
      "tc",
      { action: "update", agent_id: profile.id, name: "Renamed" },
      undefined,
    );
    const updated = agents().get(profile.id)!.getProfile();
    expect(updated.name).toBe("Renamed");
    expect(updated.quickLinks).toEqual(["notes/a.md"]);
  });

  it("surfaces quick links in list and get output", async () => {
    const profile = await seedProfileContent(
      `---\nname: World Builder\nquickLinks:\n  - world/characters.md\n---\n\nYou are a world building assistant.`,
    );
    const listed = await makeTool().execute("tc", { action: "list" }, undefined);
    expect(listed.content[0].text).toContain("world/characters.md");
    const got = await makeTool().execute(
      "tc",
      { action: "get", agent_id: profile.id },
      undefined,
    );
    expect(got.content[0].text).toContain("world/characters.md");
  });

  it("reports a missing agent id", async () => {
    const result = await makeTool().execute(
      "tc",
      { action: "update", agent_id: "nope", name: "x" },
      undefined,
    );
    expect(result.details.error).toBe(true);
    expect(result.content[0].text).toContain("not found");
  });

  it("emits agent/created for create and agent/updated for update", async () => {
    const seen: string[] = [];
    opened.handle.ctx.on("agent/created", () => seen.push("created"));
    opened.handle.ctx.on("agent/updated", () => seen.push("updated"));
    const created = await makeTool().execute(
      "tc",
      { action: "create", name: "Ev", system_prompt: "p" },
      undefined,
    );
    await makeTool().execute(
      "tc",
      { action: "update", agent_id: created.details.agentId, name: "Ev2" },
      undefined,
    );
    await vi.waitFor(() => expect(seen).toEqual(["created", "updated"]));
  });

  it("materializes a full timePerception config when create enables it", async () => {
    const before = Date.now();
    const result = await makeTool().execute(
      "tc",
      { action: "create", name: "TP", system_prompt: "p", time_perception: { enabled: true } },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    const tp = (await readFrontmatter(result.details.agentId!)).timePerception as Record<string, unknown>;
    expect(tp.enabled).toBe(true);
    expect(tp.flowRate).toBe(1);
    expect(tp.epochMs).toBeGreaterThanOrEqual(before);
    expect(tp.startMs).toBe(tp.epochMs);
    expect(tp.timeZone).toBeUndefined();
  });

  it("omits timePerception when create disables it", async () => {
    const result = await makeTool().execute(
      "tc",
      { action: "create", name: "TP", system_prompt: "p", time_perception: { enabled: false } },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    expect((await readFrontmatter(result.details.agentId!)).timePerception).toBeUndefined();
  });

  it("enables timePerception without existing config by materializing defaults", async () => {
    const before = Date.now();
    const profile = await seedAgent();
    const result = await makeTool().execute(
      "tc",
      { action: "update", agent_id: profile.id, time_perception: { enabled: true } },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    const tp = (await readFrontmatter(profile.id)).timePerception as Record<string, unknown>;
    expect(tp.enabled).toBe(true);
    expect(tp.flowRate).toBe(1);
    expect(tp.epochMs).toBeGreaterThanOrEqual(before);
    expect(tp.startMs).toBe(tp.epochMs);
  });

  it("enables timePerception while keeping existing anchor, start, flowRate and timeZone", async () => {
    const profile = await seedProfileContent(PROFILE_WITH_TP_OFF);
    const result = await makeTool().execute(
      "tc",
      { action: "update", agent_id: profile.id, time_perception: { enabled: true } },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    expect(await readFrontmatter(profile.id)).toMatchObject({
      timePerception: {
        enabled: true,
        epochMs: 1704067200000,
        startMs: 1704067200000,
        flowRate: 60,
        timeZone: "Asia/Shanghai",
      },
    });
  });

  it("removes timePerception from frontmatter when disabled on update", async () => {
    const profile = await seedProfileContent(PROFILE_WITH_TP_ON);
    const result = await makeTool().execute(
      "tc",
      { action: "update", agent_id: profile.id, time_perception: { enabled: false } },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    expect((await readFrontmatter(profile.id)).timePerception).toBeUndefined();
  });

  it("materializes missing timePerception fields when enabling a partial config", async () => {
    const before = Date.now();
    const profile = await seedProfileContent(
      `---\nname: Time Keeper\ntimePerception:\n  enabled: false\n---\n\nYou keep time.`,
    );
    const result = await makeTool().execute(
      "tc",
      { action: "update", agent_id: profile.id, time_perception: { enabled: true } },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    expect(await readFrontmatter(profile.id)).toMatchObject({
      timePerception: {
        enabled: true,
        epochMs: expect.any(Number),
        startMs: expect.any(Number),
        flowRate: 1,
      },
    });
    const tp = (await readFrontmatter(profile.id)).timePerception as Record<string, number>;
    expect(tp.epochMs).toBeGreaterThanOrEqual(before);
    expect(tp.startMs).toBe(tp.epochMs);
  });

  it("falls back to existing epochMs for startMs when enabling a partial config", async () => {
    const profile = await seedProfileContent(
      `---\nname: Time Keeper\ntimePerception:\n  enabled: false\n  epochMs: 1704067200000\n  flowRate: 30\n---\n\nYou keep time.`,
    );
    const result = await makeTool().execute(
      "tc",
      { action: "update", agent_id: profile.id, time_perception: { enabled: true } },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    expect(await readFrontmatter(profile.id)).toMatchObject({
      timePerception: {
        enabled: true,
        epochMs: 1704067200000,
        startMs: 1704067200000,
        flowRate: 30,
      },
    });
  });

  it("ignores a non-object timePerception value when enabling", async () => {
    const profile = await seedProfileContent(
      `---\nname: Time Keeper\ntimePerception:\n  - junk\n---\n\nYou keep time.`,
    );
    const result = await makeTool().execute(
      "tc",
      { action: "update", agent_id: profile.id, time_perception: { enabled: true } },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    expect(await readFrontmatter(profile.id)).toMatchObject({
      timePerception: { enabled: true, flowRate: 1 },
    });
  });

  it("surfaces timePerception state in list and get output", async () => {
    const profile = await seedProfileContent(PROFILE_WITH_TP_OFF);
    const listed = await makeTool().execute("tc", { action: "list" }, undefined);
    expect(listed.content[0].text).toContain("timePerception");
    expect(listed.content[0].text).toContain("2024-01-01T00:00:00.000Z");
    expect(listed.content[0].text).toContain("Asia/Shanghai");
    const got = await makeTool().execute(
      "tc",
      { action: "get", agent_id: profile.id },
      undefined,
    );
    expect(got.content[0].text).toContain("timePerception");
    expect(got.content[0].text).toContain("2024-01-01T00:00:00.000Z");
  });

  it("keeps timePerception untouched on update when the param is omitted", async () => {
    const profile = await seedProfileContent(PROFILE_WITH_TP_ON);
    await makeTool().execute(
      "tc",
      { action: "update", agent_id: profile.id, name: "Renamed" },
      undefined,
    );
    expect(await readFrontmatter(profile.id)).toMatchObject({
      name: "Renamed",
      timePerception: { enabled: true, flowRate: 60 },
    });
  });
});

describe("isManageAgentWriteAction", () => {
  it("only treats create/update as write actions", () => {
    expect(isManageAgentWriteAction({ action: "create" })).toBe(true);
    expect(isManageAgentWriteAction({ action: "update" })).toBe(true);
    expect(isManageAgentWriteAction({ action: "list" })).toBe(false);
    expect(isManageAgentWriteAction({ action: "get" })).toBe(false);
    expect(isManageAgentWriteAction(null)).toBe(false);
  });
});
