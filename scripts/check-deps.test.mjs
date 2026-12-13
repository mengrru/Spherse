import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import {
  checkWorkspaceDeps,
  extractCssSpecifiers,
  extractTsSpecifiers,
  parseMaxTypesNodeMajor,
  parseNvmrcMajor,
  typesPackageNameFor,
} from "./check-deps.mjs";

function writeFiles(baseDir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(baseDir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
}

function withFixture(files, fn) {
  const dir = mkdtempSync(join(tmpdir(), "spherse-check-deps-"));
  try {
    writeFiles(dir, files);
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function baseFixture() {
  return {
    ".nvmrc": "22.19.0\n",
    "package.json": {
      name: "fixture-root",
      private: true,
      engines: { node: ">=22.19.0" },
      workspaces: ["packages/core", "packages/desktop", "packages/web"],
      devDependencies: {
        "@types/node": "^22.19.0",
        eslint: "^9.0.0",
      },
    },
    "eslint.config.js": 'import eslint from "eslint";\nexport default [eslint];\n',
    "packages/core/package.json": {
      name: "@spherse/core",
      version: "0.1.0",
      dependencies: { yaml: "^2.7.0" },
      devDependencies: { "@types/node": "^22.19.0", vitest: "^4.1.6" },
    },
    "packages/core/src/index.ts": 'import fs from "node:fs";\nimport yaml from "yaml";\nexport { fs, yaml };\n',
    "packages/desktop/package.json": {
      name: "@spherse/desktop",
      version: "0.1.0",
      dependencies: { "@spherse/core": "*", "electron-store": "^11.0.2" },
      devDependencies: {
        "@types/node": "^22.19.0",
        electron: "41.10.7",
        react: "^19.0.0",
      },
    },
    "packages/desktop/electron/main.ts":
      'import path from "node:path";\nimport { app } from "electron";\nimport Store from "electron-store";\nimport "@spherse/core";\nexport { path, app, Store };\n',
    "packages/desktop/src/main.tsx": 'import React from "react";\nexport const x = React;\n',
    "packages/web/package.json": {
      name: "@spherse/web",
      version: "0.1.0",
      dependencies: { "@spherse/core": "*", react: "^19.0.0" },
      devDependencies: { tailwindcss: "^4.2.4", vitest: "^4.1.6" },
    },
    "packages/web/src/styles.css": '@import "tailwindcss" source("../app");\n',
    "packages/web/src/app.tsx": 'import React from "react";\nexport const App = () => React;\n',
  };
}

describe("check-deps unit helpers", () => {
  it("extracts TS imports, type-only inline imports/exports, side-effect imports, and resolves", () => {
    const src = [
      'import type { A } from "type-only-pkg";',
      'import { type B, type C } from "@scope/inline-type";',
      'import DefaultVal, { type D } from "mixed-runtime";',
      'import {} from "side-effect-empty";',
      'export { type E } from "reexport-type";',
      'export { F } from "reexport-runtime";',
      'const m = await import("dynamic-pkg/sub?raw");',
      'const cjs = require("cjs-pkg");',
      'const r = require.resolve("resolved-pkg");',
      'const u = import.meta.resolve("meta-resolved");',
      'const ignored = new.target.resolve("not-an-import");',
      'vi.mock("mocked-pkg");',
      'vi.doMock("domocked-pkg");',
      'await vi.importActual("actual-pkg");',
      'await vi.importMock("impmock-pkg");',
      'type T = import("import-type-node-pkg").Bar;',
      'import fs from "node:sqlite";',
    ].join("\n");

    const { imports, usesNodeBuiltin } = extractTsSpecifiers("file.ts", src);
    assert.equal(usesNodeBuiltin, true);
    const byPkg = new Map(imports.map((i) => [i.pkg, i.isTypeOnly]));
    assert.equal(byPkg.get("type-only-pkg"), true);
    assert.equal(byPkg.get("@scope/inline-type"), true);
    assert.equal(byPkg.get("mixed-runtime"), false);
    assert.equal(byPkg.get("side-effect-empty"), false);
    assert.equal(byPkg.get("reexport-type"), true);
    assert.equal(byPkg.get("reexport-runtime"), false);
    assert.equal(byPkg.get("dynamic-pkg"), false);
    assert.equal(byPkg.get("cjs-pkg"), false);
    assert.equal(byPkg.get("resolved-pkg"), false);
    assert.equal(byPkg.get("meta-resolved"), false);
    assert.equal(byPkg.has("not-an-import"), false);
    assert.equal(byPkg.get("mocked-pkg"), false);
    assert.equal(byPkg.get("domocked-pkg"), false);
    assert.equal(byPkg.get("actual-pkg"), false);
    assert.equal(byPkg.get("impmock-pkg"), false);
    assert.equal(byPkg.get("import-type-node-pkg"), true);
    assert.equal(byPkg.has("node:sqlite"), false);
  });

  it("extracts CSS @import with quotes, url(), and ignores comments", () => {
    const css = [
      '/* @import "commented-out"; */',
      '@import "tailwindcss" source("../app");',
      "@import 'tw-animate-css';",
      '@import url("pkg-a/index.css");',
      "@import url(pkg-b/base.css);",
      '@import "./local.css";',
    ].join("\n");
    const pkgs = extractCssSpecifiers(css).map((i) => i.pkg);
    assert.deepEqual(pkgs, ["tailwindcss", "tw-animate-css", "pkg-a", "pkg-b"]);
  });

  it("maps scoped and unscoped packages to @types names", () => {
    assert.equal(typesPackageNameFor("mdast"), "@types/mdast");
    assert.equal(typesPackageNameFor("@scope/pkg"), "@types/scope__pkg");
  });

  it("enforces bounded single-major semver for @types/node and parses .nvmrc", () => {
    assert.equal(parseMaxTypesNodeMajor("^22.19.0"), 22);
    assert.equal(parseMaxTypesNodeMajor("~22.19.0"), 22);
    assert.equal(parseMaxTypesNodeMajor("22.19.0"), 22);
    assert.equal(parseMaxTypesNodeMajor("22.x"), 22);
    assert.equal(parseMaxTypesNodeMajor("22.*"), 22);
    assert.equal(parseMaxTypesNodeMajor(">=22.0.0"), null);
    assert.equal(parseMaxTypesNodeMajor("^22.0.0 || ^25.0.0"), null);
    assert.equal(parseMaxTypesNodeMajor("*"), null);
    assert.equal(parseMaxTypesNodeMajor("latest"), null);

    assert.equal(parseNvmrcMajor("22.19.0\n"), 22);
    assert.equal(parseNvmrcMajor("v22.19.0"), 22);
    assert.equal(parseNvmrcMajor("lts/*"), null);
  });
});

describe("checkWorkspaceDeps end-to-end rules", () => {
  it("passes on a clean fixture", () => {
    withFixture(baseFixture(), (dir) => {
      const report = checkWorkspaceDeps(dir);
      assert.equal(report.ok, true, JSON.stringify(report.errors, null, 2));
    });
  });

  it("detects phantom prod, dev, CSS, and root dependencies while allowing @types for import type", () => {
    const files = baseFixture();
    files["packages/web/src/app.tsx"] =
      'import React from "react";\nimport { toast } from "sonner";\nimport type { Root } from "mdast";\nimport type { Foo } from "@acme/bar";\nexport type { Root, Foo };\nexport const x = [React, toast];\n';
    files["packages/web/package.json"].devDependencies["@types/mdast"] = "^4.0.4";
    files["packages/web/package.json"].devDependencies["@types/acme__bar"] = "^1.0.0";
    files["packages/web/src/styles.css"] = '@import "tailwindcss";\n@import "tw-animate-css";\n';
    files["packages/core/src/__tests__/a.test.ts"] = 'import WebSocket from "ws";\nexport { WebSocket };\n';
    files["packages/web/src/skills/helper.ts"] = 'import foo from "nested-skills-phantom";\nexport { foo };\n';
    files["scripts/tool.mjs"] = 'import chalk from "chalk";\nconsole.log(chalk);\n';

    withFixture(files, (dir) => {
      const report = checkWorkspaceDeps(dir);
      assert.equal(report.ok, false);
      const msgs = report.errors.map((e) => `${e.rule}:${e.message}`);
      assert.ok(msgs.some((m) => m.includes('"sonner"')));
      assert.ok(msgs.some((m) => m.includes('"tw-animate-css"')));
      assert.ok(msgs.some((m) => m.includes('"ws"')));
      assert.ok(msgs.some((m) => m.includes('"nested-skills-phantom"')));
      assert.ok(msgs.some((m) => m.includes('"chalk"')));
      assert.ok(!msgs.some((m) => m.includes('"mdast"')));
      assert.ok(!msgs.some((m) => m.includes('"@acme/bar"')));
    });
  });

  it("enforces prod-in-dev placement including desktop electron/ vs src/ app.asar boundary", () => {
    const files = baseFixture();
    files["packages/core/package.json"].devDependencies["lodash"] = "^4.17.21";
    files["packages/core/src/index.ts"] += 'import _ from "lodash";\nexport { _ };\n';
    files["packages/desktop/package.json"].devDependencies["fastify"] = "^5.3.0";
    files["packages/desktop/electron/main.ts"] += 'import fastify from "fastify";\nexport { fastify };\n';
    files["packages/desktop/electron/main.test.ts"] = 'import fastify from "fastify";\nexport { fastify };\n';

    withFixture(files, (dir) => {
      const report = checkWorkspaceDeps(dir);
      assert.equal(report.ok, false);
      const prodInDev = report.errors.filter((e) => e.rule === "prod-in-dev");
      assert.equal(prodInDev.length, 2);
      assert.ok(prodInDev.some((e) => e.message.includes('"lodash"')));
      assert.ok(prodInDev.some((e) => e.message.includes('"fastify"') && e.message.includes("electron/main.ts")));
    });
  });

  it("detects version divergence and non-wildcard internal dependency declarations", () => {
    const files = baseFixture();
    files["packages/web/package.json"].dependencies["react"] = "^19.1.0";
    files["packages/web/package.json"].dependencies["@spherse/core"] = "^0.1.0";

    withFixture(files, (dir) => {
      const report = checkWorkspaceDeps(dir);
      assert.equal(report.ok, false);
      assert.ok(report.errors.some((e) => e.rule === "version-divergence" && e.packageName === "react"));
      assert.ok(report.errors.some((e) => e.rule === "internal-version" && e.message.includes("@spherse/core")));
    });
  });

  it("enforces @types/node major cap, bounded semver, .nvmrc match, and tsconfig node:* coverage", () => {
    const files = baseFixture();
    files["packages/core/package.json"].devDependencies["@types/node"] = "^25.8.0";
    files["package.json"].devDependencies["@types/node"] = ">=22.0.0";
    files[".nvmrc"] = "24.0.0\n";
    files["packages/web/tsconfig.json"] = { include: ["src"] };
    files["packages/web/src/structure.test.ts"] = 'import fs from "node:fs";\nexport { fs };\n';

    withFixture(files, (dir) => {
      const report = checkWorkspaceDeps(dir);
      assert.equal(report.ok, false);
      const nodeErrors = report.errors.filter((e) => e.rule === "types-node").map((e) => e.message);
      assert.ok(nodeErrors.some((m) => m.includes("exceeds engines.node major 22")));
      assert.ok(nodeErrors.some((m) => m.includes("upper-bounded single-major")));
      assert.ok(nodeErrors.some((m) => m.includes(".nvmrc major (24)")));
      assert.ok(nodeErrors.some((m) => m.includes("@spherse/web") && m.includes("without declaring @types/node")));
    });

    const missingNvmrcFiles = baseFixture();
    delete missingNvmrcFiles[".nvmrc"];
    withFixture(missingNvmrcFiles, (dir) => {
      const report = checkWorkspaceDeps(dir);
      assert.equal(report.ok, false);
      assert.ok(report.errors.some((e) => e.rule === "types-node" && e.message.includes("Missing root .nvmrc")));
    });
  });

  it("detects root workspaces topological order violations and circular internal dependencies", () => {
    const orderFiles = baseFixture();
    orderFiles["package.json"].workspaces = ["packages/desktop", "packages/core", "packages/web"];
    withFixture(orderFiles, (dir) => {
      const report = checkWorkspaceDeps(dir);
      assert.equal(report.ok, false);
      assert.ok(report.errors.some((e) => e.rule === "workspace-order"));
    });

    const cycleFiles = baseFixture();
    cycleFiles["packages/core/package.json"].dependencies["@spherse/web"] = "*";
    withFixture(cycleFiles, (dir) => {
      const report = checkWorkspaceDeps(dir);
      assert.equal(report.ok, false);
      assert.ok(report.errors.some((e) => e.rule === "dag-cycle"));
    });
  });
});
