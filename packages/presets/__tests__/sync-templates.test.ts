import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { resolveSyncAction } from "../scripts/sync-templates.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, "..");
const generatedDir = path.join(rootDir, "src", "generated");

describe("sync-templates", () => {
  const presetsConfig = JSON.parse(
    fs.readFileSync(path.join(rootDir, "presets.json"), "utf-8"),
  );

  it("generates presets.ts with PRESET_SKILLS and PRESET_AGENTS matching presets.json", async () => {
    const content = fs.readFileSync(
      path.join(generatedDir, "presets.ts"),
      "utf-8",
    );
    expect(content).toContain("export const PRESET_SKILLS");
    expect(content).toContain("export const PRESET_AGENTS");

    for (const skill of presetsConfig.presetSkills) {
      expect(content).toContain(`"dir": "${skill.dir}"`);
    }

    const { PRESET_AGENTS } = await import("../src/generated/presets.js");
    expect(PRESET_AGENTS.length).toBe(presetsConfig.presetAgents.length);

    for (const agent of presetsConfig.presetAgents) {
      const template = fs.readFileSync(
        path.join(rootDir, "templates", "preset-agents", `${agent.dir}.md`),
        "utf-8",
      );
      const name = template.match(/^name:\s*(.+)$/m)?.[1].trim();
      expect(name).toBeDefined();
      const generated = PRESET_AGENTS.find((a) => a.slugBase === agent.slugBase);
      expect(generated).toBeDefined();
      expect(generated?.name).toBe(name);
      expect(generated?.content).toBe(template);
      expect(content).toContain(`"slugBase": "${agent.slugBase}"`);
    }
  });

  it("generates preset-skills.ts with file entries for each declared skill", async () => {
    const content = fs.readFileSync(
      path.join(generatedDir, "preset-skills.ts"),
      "utf-8",
    );
    expect(content).toContain("export const PRESET_SKILL_SOURCES");

    const { PRESET_SKILL_SOURCES } = await import(
      "../src/generated/preset-skills.js"
    );

    expect(PRESET_SKILL_SOURCES.length).toBe(
      presetsConfig.presetSkills.length,
    );

    for (const source of PRESET_SKILL_SOURCES) {
      expect(source.dir).toBeDefined();
      expect(source.files.length).toBeGreaterThanOrEqual(1);
      const skillMd = source.files.find(
        (f) => f.relativePath === "SKILL.md",
      );
      expect(skillMd).toBeDefined();
      expect(skillMd?.content).toBeTruthy();

      const skillDir = path.join(rootDir, "skills", source.dir);
      for (const file of source.files) {
        const fullPath = path.join(skillDir, file.relativePath);
        expect(fs.existsSync(fullPath)).toBe(true);
        const actual = fs.readFileSync(fullPath, "utf-8");
        expect(file.content).toBe(actual);
      }
    }
  });

  it("generates agent-template.ts with AGENT_TEMPLATE constant", () => {
    const content = fs.readFileSync(
      path.join(generatedDir, "agent-template.ts"),
      "utf-8",
    );
    expect(content).toContain("export const AGENT_TEMPLATE");
    expect(content).toContain("tools:");
  });

  it("generates agents-index-template.ts with AGENTS_INDEX_TEMPLATE constant", async () => {
    const content = fs.readFileSync(
      path.join(generatedDir, "agents-index-template.ts"),
      "utf-8",
    );
    expect(content).toContain("export const AGENTS_INDEX_TEMPLATE");
    const { AGENTS_INDEX_TEMPLATE } = await import(
      "../src/generated/agents-index-template.js"
    );
    expect(typeof AGENTS_INDEX_TEMPLATE).toBe("string");
    expect(AGENTS_INDEX_TEMPLATE.length).toBeGreaterThan(0);
    const sourceFile = fs.readFileSync(
      path.join(rootDir, "templates", "agents-index-template.md"),
      "utf-8",
    );
    expect(AGENTS_INDEX_TEMPLATE).toBe(sourceFile);
  });

  it("resolves Turbo pretest skip, Turbo prebuild force-run, and local mtime shortcut accurately", () => {
    expect(
      resolveSyncAction({
        env: { TURBO_HASH: "abc", npm_lifecycle_event: "pretest" },
        outputsExist: true,
        outputsUpToDate: false,
      }),
    ).toBe("skip-turbo-pretest");

    expect(
      resolveSyncAction({
        env: { TURBO_HASH: "abc", npm_lifecycle_event: "pretest" },
        outputsExist: false,
        outputsUpToDate: false,
      }),
    ).toBe("run");

    expect(
      resolveSyncAction({
        env: { TURBO_HASH: "abc", npm_lifecycle_event: "prebuild" },
        outputsExist: true,
        outputsUpToDate: true,
      }),
    ).toBe("run-turbo-build");

    expect(
      resolveSyncAction({
        env: { npm_lifecycle_event: "prebuild" },
        outputsExist: true,
        outputsUpToDate: true,
      }),
    ).toBe("skip-up-to-date");

    expect(
      resolveSyncAction({
        env: { npm_lifecycle_event: "pretest" },
        outputsExist: true,
        outputsUpToDate: false,
      }),
    ).toBe("run");
  });
});
