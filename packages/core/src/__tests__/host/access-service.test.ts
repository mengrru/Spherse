import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Component, Context } from "../../cordis.js";
import type { AgentProfile } from "../../types.js";
import { llmAccessPolicy, serverAccessPolicy, type AccessPolicy } from "../../services/access/access-policy.js";
import type { PathRule } from "../../services/access/path-category.js";
import { AccessService } from "../../services/access/access-service.js";
import { closeProject, createTempProject, makeStorage, openTempProject, type OpenedProject } from "../helpers.js";
import { openProject } from "../../host/open-project.js";

const PROFILE: AgentProfile = { id: "a1", name: "A", slug: "a", systemPrompt: "", filePath: "" };

const PRIVATE_RULE: PathRule = {
  match: /^private\//,
  category: "private",
  llm: { read: false, write: false },
};

const SAMPLE_PATHS = [
  "AGENTS.md",
  "CHANGELOG.md",
  "docs/a.md",
  "docs/deep/b.md",
  ".spherse/project.yaml",
  ".spherse/theme.css",
  ".spherse/skills/x/SKILL.md",
  ".spherse/agents/a/profile.md",
  ".spherse/agents/a/skills/x/SKILL.md",
  ".spherse/agents/a/memory/core.md",
  "private/x.md",
  "../escape.md",
];

function expectSameDecisions(actual: AccessPolicy, expected: AccessPolicy, paths: readonly string[]): void {
  for (const p of paths) {
    expect([p, "canRead", actual.canRead(p)]).toEqual([p, "canRead", expected.canRead(p)]);
    expect([p, "canWrite", actual.canWrite(p)]).toEqual([p, "canWrite", expected.canWrite(p)]);
    expect([p, "canTransferDest", actual.canTransferDest(p)]).toEqual([p, "canTransferDest", expected.canTransferDest(p)]);
    expect([p, "canMoveSource", actual.canMoveSource(p)]).toEqual([p, "canMoveSource", expected.canMoveSource(p)]);
  }
}

describe("AccessService", () => {
  let opened: OpenedProject;

  beforeEach(async () => {
    opened = await openTempProject({ existing: true });
  });

  afterEach(async () => {
    await closeProject(opened);
  });

  const access = () => opened.handle.access;

  it("a rule registered from a plugin is removed when that plugin fiber is disposed", async () => {
    const plugin = opened.handle.ctx.use({
      name: "rule-plugin",
      inject: ["access"],
      apply(ctx: Context) {
        ctx.access.register(PRIVATE_RULE);
      },
    });
    await plugin;
    expect(access().rules()).toEqual([PRIVATE_RULE]);
    await plugin.dispose();
    expect(access().rules()).toEqual([]);
  });

  it("starts with no rules and registers them copy-on-write with an effect-based disposer", () => {
    expect(access()).toBeInstanceOf(AccessService);
    expect(access().rules()).toEqual([]);

    const before = access().rules();
    const dispose = access().register(PRIVATE_RULE);

    expect(access().rules()).toEqual([PRIVATE_RULE]);
    expect(before).toEqual([]);

    dispose();
    expect(access().rules()).toEqual([]);
  });

  it("forAgent mirrors llmAccessPolicy with the project denied paths", async () => {
    await opened.handle.project.updateAiAccessSettings(["secret"]);
    const policy = access().forAgent(PROFILE);

    expect(policy.canRead("docs/a.md")).toBe(true);
    expect(policy.canRead("secret/x.md")).toBe(false);
    expect(policy.canRead("secret")).toBe(false);
    expect(policy.canWrite("docs/a.md")).toBe(true);
    expect(policy.canWrite("CHANGELOG.md")).toBe(true);
    expect(policy.canWrite(".spherse/skills/x/SKILL.md")).toBe(true);
    expect(policy.canWrite(".spherse/project.yaml")).toBe(false);
    expect(policy.canRead(".spherse/agents/a/profile.md")).toBe(true);
    expect(() => policy.assertWrite(".spherse/agents/a/profile.md")).toThrow(/not permitted/);
    expect(() => policy.assertRead("secret/x.md")).toThrow(/blocked by denied path "secret"/);
    expect(policy.canRead("../escape.md")).toBe(false);

    await opened.handle.project.updateAiAccessSettings(["CHANGELOG.md"]);
    expect(policy.canRead("CHANGELOG.md")).toBe(false);
    expect(policy.canWrite("CHANGELOG.md")).toBe(false);
  });

  it("forAgent honors registered rules", () => {
    access().register(PRIVATE_RULE);
    const policy = access().forAgent(PROFILE);

    expect(policy.canRead("private/x.md")).toBe(false);
    expect(policy.canWrite("private/x.md")).toBe(false);
    expect(policy.canRead("private.md")).toBe(true);
    expect(() => policy.assertRead("private/x.md")).toThrow(/category "private"/);
  });

  it("forAgent stays live to settings and rule changes", async () => {
    const policy = access().forAgent(PROFILE);
    expect(policy.canRead("secret/x.md")).toBe(true);
    expect(policy.canWrite("private/x.md")).toBe(true);

    await opened.handle.project.updateAiAccessSettings(["secret"]);
    expect(policy.canRead("secret/x.md")).toBe(false);

    const dispose = access().register(PRIVATE_RULE);
    expect(policy.canWrite("private/x.md")).toBe(false);

    dispose();
    expect(policy.canWrite("private/x.md")).toBe(true);

    await opened.handle.project.updateAiAccessSettings([]);
    expect(policy.canRead("secret/x.md")).toBe(true);
  });

  it("agrees with the pure llmAccessPolicy for the same inputs", async () => {
    await opened.handle.project.updateAiAccessSettings(["secret", "private"]);
    access().register({ match: /^docs\/locked\//, category: "locked", llm: { read: true, write: false } });
    access().register(PRIVATE_RULE);

    const expected = llmAccessPolicy(
      opened.root,
      ["secret", "private"],
      [
        { match: /^docs\/locked\//, category: "locked", llm: { read: true, write: false } },
        PRIVATE_RULE,
      ],
    );

    expectSameDecisions(access().forAgent(PROFILE), expected, SAMPLE_PATHS.concat(["docs/locked/a.md"]));
  });

  it("forAgent judges absolute in-root and backslash spellings exactly like the relative ones", async () => {
    await opened.handle.project.updateAiAccessSettings(["secret"]);
    access().register(PRIVATE_RULE);
    const policy = access().forAgent(PROFILE);
    const abs = (p: string) => `${opened.root}/${p}`;
    const win = (p: string) => p.replace(/\//g, "\\");

    for (const p of SAMPLE_PATHS.filter((path) => !path.startsWith(".."))) {
      expect([p, "canRead", policy.canRead(abs(p))]).toEqual([p, "canRead", policy.canRead(p)]);
      expect([p, "canWrite", policy.canWrite(abs(p))]).toEqual([p, "canWrite", policy.canWrite(p)]);
      expect([p, "canWrite", policy.canWrite(win(p))]).toEqual([p, "canWrite", policy.canWrite(p)]);
    }

    expect(policy.canRead(abs(".spherse/agents/a/mcp.json"))).toBe(false);
    expect(policy.canRead(".spherse\\agents\\a\\mcp.json")).toBe(false);
    expect(() => policy.assertRead(abs("secret/x.md"))).toThrow(/blocked by denied path "secret"/);
    expect(policy.canRead(abs("private/x.md"))).toBe(false);
  });

  it("serverPolicy denies engine-internal paths given as absolute in-root paths", () => {
    const policy = access().serverPolicy();
    const abs = (p: string) => `${opened.root}/${p}`;

    expect(policy.canWrite(abs(".spherse/project.yaml"))).toBe(false);
    expect(policy.canWrite(abs(".spherse/agents/a/profile.md"))).toBe(false);
    expect(policy.canRead(abs(".spherse/agents/a/mcp.json"))).toBe(false);
    expect(policy.canWrite(abs("docs/a.md"))).toBe(true);
    expect(policy.canWrite(abs("AGENTS.md"))).toBe(true);
  });

  it("serverPolicy mirrors serverAccessPolicy(root) and is memoized", () => {
    const expected = serverAccessPolicy(opened.root);
    const policy = access().serverPolicy();

    expectSameDecisions(policy, expected, SAMPLE_PATHS);
    expect(policy.canWrite(".spherse/attachments/photo.png")).toBe(true);
    expect(policy.canRead(".spherse/project.yaml")).toBe(false);
    expect(access().serverPolicy()).toBe(policy);
  });

  it("drops rules registered through a plugin when the plugin fiber is disposed", async () => {
    const plugin: Component = {
      name: "rule-plugin",
      inject: ["access"],
      apply(ctx: Context) {
        return ctx.access.register(PRIVATE_RULE);
      },
    };

    const fiber = opened.handle.ctx.use(plugin);
    await fiber;
    expect(access().rules()).toEqual([PRIVATE_RULE]);
    expect(access().forAgent(PROFILE).canRead("private/x.md")).toBe(false);

    await fiber.dispose();
    expect(access().rules()).toEqual([]);
    expect(access().forAgent(PROFILE).canRead("private/x.md")).toBe(true);
  });

  it("keeps registered rules per project", async () => {
    const otherRoot = await createTempProject();
    const other = await openProject(opened.host.ctx, { projectRoot: otherRoot, storage: makeStorage(otherRoot) });
    try {
      access().register(PRIVATE_RULE);

      expect(other.access.rules()).toEqual([]);
      expect(other.access.forAgent(PROFILE).canRead("private/x.md")).toBe(true);
      expect(access().forAgent(PROFILE).canRead("private/x.md")).toBe(false);
      expect(access().serverPolicy()).not.toBe(other.access.serverPolicy());
    } finally {
      await other.fiber.dispose();
    }
  });
});
