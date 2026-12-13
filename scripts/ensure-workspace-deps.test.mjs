import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import {
  collectExpectedDistFiles,
  ensureWorkspaceDeps,
  planUpstreamBuilds,
  resolveTransitiveUpstreams,
} from "./ensure-workspace-deps.mjs";

function writeFiles(baseDir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(baseDir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
}

function setMtime(filePath, sec) {
  utimesSync(filePath, sec, sec);
}

function withWorkspaceFixture(fn) {
  const dir = mkdtempSync(join(tmpdir(), "spherse-ensure-deps-"));
  try {
    writeFiles(dir, {
      "package.json": {
        name: "root",
        private: true,
        workspaces: ["packages/presets", "packages/core", "packages/app", "packages/desktop"],
      },
      "tsconfig.base.json": { compilerOptions: { strict: true } },
      "packages/presets/package.json": {
        name: "@spherse/presets",
        version: "0.1.0",
        main: "dist/index.js",
        types: "dist/index.d.ts",
        exports: {
          ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
          "./skills": "./dist/generated/preset-skills.js",
        },
        scripts: { build: "tsc" },
      },
      "packages/presets/tsconfig.json": { extends: "../../tsconfig.base.json" },
      "packages/presets/templates/agent-template.md": "# agent\n",
      "packages/presets/skills/demo/SKILL.md": "# demo\n",
      "packages/presets/src/index.ts": "export const p = 1;\n",
      "packages/core/package.json": {
        name: "@spherse/core",
        version: "0.1.0",
        main: "dist/index.js",
        exports: {
          ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
          "./package.json": "./package.json",
        },
        scripts: { build: "tsc" },
        dependencies: { "@spherse/presets": "*" },
      },
      "packages/core/tsconfig.json": { extends: "../../tsconfig.base.json" },
      "packages/core/src/index.ts": "export const c = 1;\n",
      "packages/app/package.json": {
        name: "@spherse/app",
        version: "0.1.0",
        dependencies: { "@spherse/core": "*" },
      },
      "packages/app/src/main.tsx": "export const a = 1;\n",
      "packages/desktop/package.json": {
        name: "@spherse/desktop",
        version: "0.1.0",
        dependencies: { "@spherse/core": "*" },
        devDependencies: { "@spherse/app": "*" },
      },
    });
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function populateFreshDist(dir, baseTime = 1_700_000_000) {
  const inputFiles = [
    "tsconfig.base.json",
    "packages/presets/package.json",
    "packages/presets/tsconfig.json",
    "packages/presets/templates/agent-template.md",
    "packages/presets/skills/demo/SKILL.md",
    "packages/presets/src/index.ts",
    "packages/core/package.json",
    "packages/core/tsconfig.json",
    "packages/core/src/index.ts",
    "packages/app/package.json",
    "packages/app/src/main.tsx",
  ];
  for (const rel of inputFiles) {
    setMtime(join(dir, rel), baseTime);
  }

  writeFiles(dir, {
    "packages/presets/src/generated/agent-template.ts": "export const A = '';\n",
    "packages/presets/src/generated/agent-theme-template.ts": "export const B = '';\n",
    "packages/presets/src/generated/agents-index-template.ts": "export const C = '';\n",
    "packages/presets/src/generated/presets.ts": "export const D = [];\n",
    "packages/presets/src/generated/preset-skills.ts": "export const E = [];\n",
    "packages/presets/dist/index.js": "export const p = 1;\n",
    "packages/presets/dist/index.d.ts": "export declare const p: number;\n",
    "packages/presets/dist/generated/preset-skills.js": "export const E = [];\n",
    "packages/core/dist/index.js": "export const c = 1;\n",
    "packages/core/dist/index.d.ts": "export declare const c: number;\n",
  });

  const presetsOutputs = [
    "packages/presets/dist/index.js",
    "packages/presets/dist/index.d.ts",
    "packages/presets/dist/generated/preset-skills.js",
  ];
  for (const rel of presetsOutputs) setMtime(join(dir, rel), baseTime + 10);

  const coreOutputs = ["packages/core/dist/index.js", "packages/core/dist/index.d.ts"];
  for (const rel of coreOutputs) setMtime(join(dir, rel), baseTime + 20);
}

describe("ensure-workspace-deps", () => {
  it("normalizes main, types, and nested/string exports into dist file paths", () => {
    const files = collectExpectedDistFiles({
      main: "dist/index.js",
      types: "dist/index.d.ts",
      exports: {
        ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
        "./browser": "./dist/browser.js",
        "./package.json": "./package.json",
        "./sub": ["./dist/sub.js", null],
      },
    });
    assert.deepEqual(files.sort(), ["dist/browser.js", "dist/index.d.ts", "dist/index.js", "dist/sub.js"]);
  });

  it("plans full build when dist outputs are missing and skips when outputs are fresh", () => {
    withWorkspaceFixture((dir) => {
      const coldPlan = planUpstreamBuilds(dir, "@spherse/desktop");
      assert.deepEqual(
        coldPlan.toBuild.map((b) => b.name),
        ["@spherse/presets", "@spherse/core"],
      );

      populateFreshDist(dir);
      const warmPlan = planUpstreamBuilds(dir, "@spherse/desktop");
      assert.deepEqual(warmPlan.toBuild, []);
    });
  });

  it("rebuilds presets and cascades to core when templates or tsconfig.base.json change", () => {
    withWorkspaceFixture((dir) => {
      const baseTime = 1_700_000_000;
      populateFreshDist(dir, baseTime);

      setMtime(join(dir, "packages/presets/templates/agent-template.md"), baseTime + 30);
      const templatePlan = planUpstreamBuilds(dir, "@spherse/desktop");
      assert.deepEqual(
        templatePlan.toBuild.map((b) => b.name),
        ["@spherse/presets", "@spherse/core"],
      );

      populateFreshDist(dir, baseTime);
      writeFiles(dir, { "packages/presets/README.md": "docs only\n" });
      setMtime(join(dir, "packages/presets/README.md"), baseTime + 30);
      const readmePlan = planUpstreamBuilds(dir, "@spherse/desktop");
      assert.deepEqual(readmePlan.toBuild, []);

      setMtime(join(dir, "tsconfig.base.json"), baseTime + 40);
      const tsconfigPlan = planUpstreamBuilds(dir, "@spherse/desktop");
      assert.deepEqual(
        tsconfigPlan.toBuild.map((b) => b.name),
        ["@spherse/presets", "@spherse/core"],
      );
    });
  });

  it("cascades via willRebuild even when upstream input mtime stays older than downstream dist", () => {
    withWorkspaceFixture((dir) => {
      const baseTime = 1_700_000_000;
      populateFreshDist(dir, baseTime);

      setMtime(join(dir, "packages/presets/skills/demo/SKILL.md"), baseTime + 15);
      const plan = planUpstreamBuilds(dir, "@spherse/desktop");
      assert.deepEqual(
        plan.toBuild.map((b) => ({ name: b.name, reason: b.reason })),
        [
          { name: "@spherse/presets", reason: "inputs newer than dist" },
          { name: "@spherse/core", reason: "upstream @spherse/presets rebuilt" },
        ],
      );
    });
  });

  it("requires all 5 presets generated files and tracks nested src/build inputs", () => {
    withWorkspaceFixture((dir) => {
      const baseTime = 1_700_000_000;
      populateFreshDist(dir, baseTime);

      rmSync(join(dir, "packages/presets/src/generated/preset-skills.ts"));
      const missingGenPlan = planUpstreamBuilds(dir, "@spherse/desktop");
      assert.equal(missingGenPlan.toBuild[0].name, "@spherse/presets");
      assert.equal(missingGenPlan.toBuild[0].reason, "missing dist outputs");

      populateFreshDist(dir, baseTime);
      writeFiles(dir, { "packages/core/src/build/helper.ts": "export const h = 1;\n" });
      setMtime(join(dir, "packages/core/src/build/helper.ts"), baseTime + 25);
      const nestedBuildPlan = planUpstreamBuilds(dir, "@spherse/desktop");
      assert.deepEqual(
        nestedBuildPlan.toBuild.map((b) => b.name),
        ["@spherse/core"],
      );
    });
  });

  it("propagates upstream dist mtime to rebuild stale downstream packages after external rebuild", () => {
    withWorkspaceFixture((dir) => {
      const baseTime = 1_700_000_000;
      populateFreshDist(dir, baseTime);

      setMtime(join(dir, "packages/presets/dist/index.js"), baseTime + 50);
      const plan = planUpstreamBuilds(dir, "@spherse/desktop");
      assert.deepEqual(
        plan.toBuild.map((b) => b.name),
        ["@spherse/core"],
      );
    });
  });

  it("detects circular dependencies and invokes runBuild callback in topological order", () => {
    withWorkspaceFixture((dir) => {
      const built = [];
      ensureWorkspaceDeps(join(dir, "packages/desktop"), {
        silent: true,
        env: {},
        runBuild: (_root, pkgName) => built.push(pkgName),
      });
      assert.deepEqual(built, ["@spherse/presets", "@spherse/core"]);

      writeFiles(dir, {
        "packages/presets/package.json": {
          name: "@spherse/presets",
          version: "0.1.0",
          dependencies: { "@spherse/core": "*" },
        },
      });
      assert.throws(() => resolveTransitiveUpstreams(dir, "@spherse/desktop"), /Circular internal workspace/);
    });
  });

  it("ignores .turbo logs when computing latest input mtime", () => {
    withWorkspaceFixture((dir) => {
      const baseTime = 1_700_000_000;
      populateFreshDist(dir, baseTime);

      writeFiles(dir, {
        "packages/presets/.turbo/turbo-build.log": "cache hit\n",
        "packages/core/.turbo/turbo-build.log": "cache hit\n",
      });
      setMtime(join(dir, "packages/presets/.turbo/turbo-build.log"), baseTime + 100);
      setMtime(join(dir, "packages/core/.turbo/turbo-build.log"), baseTime + 100);

      const plan = planUpstreamBuilds(dir, "@spherse/desktop");
      assert.deepEqual(plan.toBuild, []);
    });
  });

  it("skips rebuilds under TURBO_HASH when upstream dist outputs exist, and fails fast if missing", () => {
    withWorkspaceFixture((dir) => {
      const baseTime = 1_700_000_000;
      populateFreshDist(dir, baseTime);

      setMtime(join(dir, "packages/core/src/index.ts"), baseTime + 50);

      const built = [];
      const result = ensureWorkspaceDeps(join(dir, "packages/desktop"), {
        silent: true,
        env: { TURBO_HASH: "abc123" },
        runBuild: (_root, pkgName) => built.push(pkgName),
      });
      assert.equal(result.skippedByTurbo, true);
      assert.deepEqual(built, []);

      rmSync(join(dir, "packages/core/dist"), { recursive: true, force: true });
      assert.throws(
        () =>
          ensureWorkspaceDeps(join(dir, "packages/desktop"), {
            silent: true,
            env: { TURBO_HASH: "abc123" },
            runBuild: (_root, pkgName) => built.push(pkgName),
          }),
        /Missing upstream build outputs under TURBO_HASH.*@spherse\/core/,
      );
    });
  });
});
