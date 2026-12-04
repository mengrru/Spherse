import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { skillsGroup } from "../../../methods/skills-group.js";
import { dataOf, projectPool, type GroupedProject } from "./support.js";

interface SkillSummary {
  name: string;
  description: string;
  filePath: string;
  source: "builtin" | "project";
  files: string[];
  instructions?: string;
}

const skillFile = (project: GroupedProject, name: string): string =>
  path.join(project.root, ".spherse", "skills", name, "SKILL.md");

describe("rpc-skills on a real core project", () => {
  const pool = projectPool();

  afterEach(() => pool.closeAll());

  it("registers skills.create and skills.list in that order", async () => {
    const project = await pool.open({ groups: [skillsGroup] });

    expect([...project.rpc.methods.keys()]).toEqual(["skills.create", "skills.list"]);
    expect(skillsGroup).toMatchObject({ name: "rpc-skills", inject: ["project"], optional: false });
    expect(await project.call("skills.install", { zipPath: "/tmp/s.zip" })).toMatchObject({
      ok: false,
      error: { code: -32601, message: "Method not found: skills.install" },
    });
  });

  it("skills.create writes SKILL.md under .spherse/skills and skills.list returns it without instructions", async () => {
    const project = await pool.open({ groups: [skillsGroup] });
    const before = dataOf<SkillSummary[]>(await project.call("skills.list"));
    expect(before.length).toBeGreaterThan(0);
    expect(before.some((skill) => skill.source === "builtin")).toBe(true);
    expect(before.every((skill) => !("instructions" in skill))).toBe(true);

    const created = dataOf(await project.call("skills.create", { name: "release-notes", description: "Writes release notes", instructions: "Use the changelog." }));
    expect(created).toEqual({
      name: "release-notes",
      description: "Writes release notes",
      instructions: "Use the changelog.",
      filePath: ".spherse/skills/release-notes/SKILL.md",
      source: "project",
      files: [],
    });
    const onDisk = fs.readFileSync(skillFile(project, "release-notes"), "utf-8");
    expect(onDisk).toContain("name: release-notes");
    expect(onDisk).toContain("description: Writes release notes");
    expect(onDisk).toContain("Use the changelog.");

    const after = dataOf<SkillSummary[]>(await project.call("skills.list"));
    expect(after.find((skill) => skill.name === "release-notes")).toEqual({
      name: "release-notes",
      description: "Writes release notes",
      filePath: ".spherse/skills/release-notes/SKILL.md",
      source: "project",
      files: [],
    });
    expect(after.filter((skill) => skill.source === "project")).toHaveLength(
      before.filter((skill) => skill.source === "project").length + 1,
    );
  });

  it("maps skill store failures and rejects unknown properties", async () => {
    const project = await pool.open({ groups: [skillsGroup] });
    await project.call("skills.create", { name: "release-notes", description: "Writes release notes", instructions: "Use the changelog." });

    expect(await project.call("skills.create", { name: "release-notes", description: "d", instructions: "i" })).toMatchObject({
      ok: false,
      error: { code: 102, message: 'Skill "release-notes" already exists' },
    });
    for (const [params, message] of [
      [{ name: "a/b", description: "d", instructions: "i" }, "skill name must not contain '/', '\\', or ':'"],
      [{ name: ".hidden", description: "d", instructions: "i" }, "skill name must not start with '.'"],
      [{ name: "ok", description: "   ", instructions: "i" }, "skill description is required"],
    ] as const) {
      expect(await project.call("skills.create", params)).toMatchObject({ ok: false, error: { code: -32602, message } });
    }
    expect(fs.existsSync(path.join(project.root, ".spherse", "skills", "ok"))).toBe(false);

    expect(await project.call("skills.create", { name: "ok", description: "d", instructions: "i", extra: true })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for skills.create" },
    });
    expect(await project.call("skills.list", { extra: true })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for skills.list" },
    });
  });
});
