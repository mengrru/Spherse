import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildSkillZip } from "./rpc-marketplace-testing.js";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

describe("skills.install on a real core project", () => {
  let tmpDir: string;
  let project: TestProject;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rpc-skills-install-"));
    project = await openTestProject(tmpDir, { projectName: "SkillsInstall" });
  });

  afterEach(async () => {
    await closeTestProject(project);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("installs a local skill zip into the real project skill store", async () => {
    const zipPath = path.join(os.tmpdir(), `local-skill-${process.pid}.zip`);
    fs.writeFileSync(zipPath, buildSkillZip("local-skill", "Local skill", "1.2.3"));
    try {
      const frame = await project.call("skills.install", { zipPath });
      expect(frame).toMatchObject({
        type: "result",
        ok: true,
        data: { name: "local-skill", description: "Local skill", version: "1.2.3" },
      });
      expect(fs.readFileSync(path.join(tmpDir, ".spherse/skills/local-skill/SKILL.md"), "utf-8")).toContain(
        "name: local-skill",
      );
      const listed = await project.call("skills.list");
      expect(listed).toMatchObject({
        ok: true,
        data: expect.arrayContaining([expect.objectContaining({ name: "local-skill", source: "project" })]),
      });
    } finally {
      fs.rmSync(zipPath, { force: true });
    }
  });

  it("rejects unknown properties without touching the skill store", async () => {
    const frame = await project.call("skills.install", { zipPath: "/nowhere/skill.zip", overwrite: true });
    expect(frame).toMatchObject({ type: "result", ok: false, error: { code: -32602 } });
    expect(fs.existsSync(path.join(tmpDir, ".spherse/skills/local-skill"))).toBe(false);
  });
});
