import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import {
  checkBulletLengths,
  checkDocs,
  countArrayExportItems,
  countRpcGroups,
  countRpcSchemaMethods,
  extractBacktickPaths,
  extractMarkdownLinks,
  parseProjectStructureTree,
} from "./check-docs.mjs";

function writeFiles(baseDir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(baseDir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
}

function withFixture(files, fn) {
  const dir = mkdtempSync(join(tmpdir(), "spherse-check-docs-"));
  try {
    writeFiles(dir, files);
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function validRepoFixture() {
  return {
    "package.json": {
      name: "fixture",
      workspaces: ["packages/core", "packages/app"],
    },
    "AGENTS.md": [
      "# Fixture",
      "- `packages/core`",
      "- `packages/app`",
      "- `services/cloud`",
      "See [index](docs/official/architecture/index.md).",
    ].join("\n"),
    "README.md": "[![badge](https://example.com/a.svg)](LICENSE)\n",
    "LICENSE": "MIT\n",
    "scripts/check-docs.mjs": "export {};\n",
    "scripts/check-docs.test.mjs": "export {};\n",
    "services/cloud/go.mod": "module cloud\n",
    "packages/core/package.json": { name: "@spherse/core" },
    "packages/core/README.md": "See [core](../../docs/official/architecture/core.md).\n",
    "packages/core/src/plugins/group-tools.ts":
      "export const TOOL_PLUGINS: readonly Component[] = [aPlugin, bPlugin];\n",
    "packages/core/src/plugins/group-services.ts":
      "export const SERVICE_PLUGINS: readonly Component[] = [cPlugin];\n",
    "packages/app/package.json": { name: "@spherse/app" },
    "packages/app/src/features/chat/index.ts": "export {};\n",
    "packages/app/src/features/settings/index.ts": "export {};\n",
    "packages/contracts/src/rpc-methods.ts": [
      "export const rpcMethodSchemas = {",
      '  "a.one": { params: { pattern: "^[a-z]{2}$" }, result: {} },',
      '  "b.two": { params: {}, result: {} },',
      "} as const;",
    ].join("\n"),
    "packages/rpc/src/methods/a-group.ts": "export const a = defineProjectGroup({});\n",
    "packages/rpc/src/methods/b-group.ts": "export const b = defineAppGroup({});\n",
    "packages/rpc/README.md": "| `./methods` | 2 个基座方法组（1 个项目级 + 1 个宿主级） |\n",
    "docs/official/architecture/index.md": [
      "| `core` | core |",
      "| `app` | app |",
      "| `services/cloud` | cloud |",
    ].join("\n"),
    "docs/official/architecture/core.md": "# Core\n",
    "docs/official/architecture/capabilities.md": "内置插件 3 个，另加 Node 专属插件。\n",
    "docs/official/architecture/frontend.md": [
      "## feature 组织",
      "当前 2 个：",
      "- `chat` / `settings`",
    ].join("\n"),
    "docs/official/architecture/server.md": [
      "共 2 个方法。",
      "宿主级基座组 1 个，项目级基座组 1 个。",
    ].join("\n"),
    "docs/official/glossary.md": "| 能力插件（Component） | 共 3 个 | [cap](architecture/capabilities.md) |\n",
    "docs/official/project-structure.md": [
      "# Project Structure",
      "```",
      "spherse/",
      "├── packages/",
      "│   ├── core/",
      "│   │   └── src/",
      "│   │       └── generated/   # 构建时生成（不入版本库）",
      "│   │           └── auto.ts",
      "│   └── app/",
      "├── services/",
      "│   └── cloud/",
      "└── scripts/",
      "    └── check-docs.mjs",
      "```",
    ].join("\n"),
  };
}

describe("check-docs unit helpers", () => {
  it("extracts relative markdown links while skipping code fences, inline code, and external urls", () => {
    const md = [
      "See [a](foo/bar.md#sec) and [b](<path with space.md>) and [c](x.md \"title\").",
      "Badge: [![ci](https://example.com/ci.svg)](LICENSE)",
      "External: [web](https://example.com) [mail](mailto:a@b.com) [anchor](#top)",
      "Inline: `[fake](missing.md)`",
      "```md",
      "[fenced](missing-fence.md)",
      "```",
      "~~~",
      "[tilde](missing-tilde.md)",
      "~~~",
    ].join("\n");
    const links = extractMarkdownLinks(md);
    assert.deepEqual(
      links.map((l) => l.target),
      ["foo/bar.md", "path with space.md", "x.md", "LICENSE"],
    );
  });

  it("extracts root-relative backtick paths and skips templates, commands, and non-root services", () => {
    const md = [
      "Real: `packages/core/src/index.ts:12` `services/cloud/go.mod` `scripts/check-docs.mjs`",
      "Skip non-root services: `services/session/dispatch.ts`",
      "Skip templates: `packages/*/README.md` `docs/dev/{a,b}` `packages/<pkg>/src`",
      "Skip commands: `node scripts/check-docs.mjs`",
      "```",
      "`packages/does-not-exist/foo.ts`",
      "```",
    ].join("\n");
    const refs = extractBacktickPaths(md, ["cloud"]);
    assert.deepEqual(
      refs.map((r) => r.path),
      ["packages/core/src/index.ts", "services/cloud/go.mod", "scripts/check-docs.mjs"],
    );
  });

  it("parses project-structure ASCII tree and propagates generated skip flag to descendants", () => {
    const md = [
      "```",
      "spherse/",
      "├── packages/",
      "│   └── presets/",
      "│       └── src/",
      "│           └── generated/  # 构建时生成（不入版本库）",
      "│               └── out.ts",
      "└── scripts/",
      "    └── check-docs.mjs  # checker",
      "```",
    ].join("\n");
    const { entries, parseErrors } = parseProjectStructureTree(md);
    assert.deepEqual(parseErrors, []);
    assert.deepEqual(
      entries.map((e) => [e.path, e.skipped]),
      [
        ["packages", false],
        ["packages/presets", false],
        ["packages/presets/src", false],
        ["packages/presets/src/generated", true],
        ["packages/presets/src/generated/out.ts", true],
        ["scripts", false],
        ["scripts/check-docs.mjs", false],
      ],
    );
  });

  it("reports malformed tree lines and skipped indent depths in project-structure tree", () => {
    const md = [
      "```",
      "spherse/",
      "├── packages/",
      "  ├── bad-indent/",
      "│   │   └── skipped-depth/",
      "```",
    ].join("\n");
    const { parseErrors } = parseProjectStructureTree(md);
    assert.equal(parseErrors.length, 2);
    assert.ok(parseErrors[0].message.includes("malformed tree line"));
    assert.ok(parseErrors[1].message.includes("skipped tree indent depth"));
  });

  it("counts array export items strictly after = and ignores comments and type brackets", () => {
    const src = [
      "// export const TOOL_PLUGINS = [fake];",
      "export const TOOL_PLUGINS: readonly Component[] = [",
      "  aPlugin, // inline",
      "  /* block */ bPlugin,",
      "];",
    ].join("\n");
    assert.equal(countArrayExportItems(src, "TOOL_PLUGINS"), 2);
  });

  it("counts rpcMethodSchemas top-level properties ignoring braces inside strings and comments", () => {
    const src = [
      "// export const rpcMethodSchemas = { fake: {} };",
      "export const rpcMethodSchemas = {",
      '  "a.one": { params: Type.String({ pattern: "^[a-z]{2}(-[a-z]{2})?$" }), result: Type.Object({ x: Type.String() }) },',
      '  // "commented.out": { params: {}, result: {} },',
      '  /* "block.comment": { params: {}, result: {} }, */',
      '  "b.two": { params: Type.Object({ nested: Type.String({ default: "}" }) }), result: Type.Void() },',
      "} as const;",
    ].join("\n");
    assert.equal(countRpcSchemaMethods(src), 2);
  });

  it("counts defineProjectGroup and defineAppGroup across *-group.ts files", () => {
    withFixture(
      {
        "methods/p1-group.ts": "export const p1 = defineProjectGroup<MyConfig>({});\n",
        "methods/p2-group.ts": "// defineProjectGroup({})\nexport const p2 = defineProjectGroup({});\n",
        "methods/a1-group.ts": "export const a1 = defineAppGroup<AppCfg>({});\n",
        "methods/index.ts": "export {};\n",
      },
      (dir) => {
        assert.deepEqual(countRpcGroups(join(dir, "methods")), { project: 2, app: 1, total: 3 });
      },
    );
  });

  it("enforces bullet length warn/error thresholds using trimStart length and skips tables/fences", () => {
    const md = [
      `- ${"a".repeat(205)}`,
      `    - ${"b".repeat(265)}`,
      `1. ${"c".repeat(265)}`,
      `| ${"d".repeat(300)} |`,
      "```",
      `- ${"e".repeat(300)}`,
      "```",
    ].join("\n");
    const { errors, warnings } = checkBulletLengths("docs/official/test.md", md);
    assert.equal(warnings.length, 1);
    assert.equal(errors.length, 2);
  });
});

describe("checkDocs end-to-end fixture validation", () => {
  it("passes on a clean aligned repository fixture", () => {
    withFixture(validRepoFixture(), (dir) => {
      const { errors, warnings } = checkDocs(dir);
      assert.deepEqual(errors, []);
      assert.deepEqual(warnings, []);
    });
  });

  it("reports broken links, missing backtick paths, and stale project-structure paths", () => {
    const fx = validRepoFixture();
    fx["docs/official/architecture/core.md"] = "See [bad](nope.md) and `packages/core/src/missing.ts`.\n";
    fx["docs/official/project-structure.md"] += "\n";
    fx["docs/official/project-structure.md"] = fx["docs/official/project-structure.md"].replace(
      "    └── check-docs.mjs",
      "    ├── check-docs.mjs\n    └── ghost.mjs",
    );
    withFixture(fx, (dir) => {
      const { errors } = checkDocs(dir);
      assert.ok(errors.some((e) => e.includes('broken relative link "nope.md"')));
      assert.ok(errors.some((e) => e.includes("missing referenced path `packages/core/src/missing.ts`")));
      assert.ok(errors.some((e) => e.includes('stale tree path "scripts/ghost.mjs"')));
    });
  });

  it("reports drift in packages, features, plugins, RPC counts, and missing count anchors", () => {
    const fx = validRepoFixture();
    fx["packages/app/src/features/extra/index.ts"] = "export {};\n";
    fx["docs/official/architecture/capabilities.md"] = "# Capabilities without count\n";
    fx["docs/official/architecture/server.md"] = "共 99 个方法。\n宿主级基座组 1 个，项目级基座组 9 个。\n";
    fx["AGENTS.md"] = "# Missing packages\n";
    withFixture(fx, (dir) => {
      const { errors } = checkDocs(dir);
      assert.ok(errors.some((e) => e.includes("frontend features drift")));
      assert.ok(errors.some((e) => e.includes('feature "extra" missing')));
      assert.ok(errors.some((e) => e.includes("missing count declaration for browser-safe builtin plugins")));
      assert.ok(errors.some((e) => e.includes("RPC total methods drift")));
      assert.ok(errors.some((e) => e.includes("RPC project base groups drift")));
      assert.ok(errors.some((e) => e.includes("AGENTS.md: missing workspace entry `packages/core`")));
    });
  });

  it("reports file line/byte budget violations and allows data-conventions override budget", () => {
    const fx = validRepoFixture();
    fx["docs/official/architecture/core.md"] = Array.from({ length: 225 }, (_, i) => `line ${i}`).join("\n");
    fx["docs/official/architecture/i18n.md"] = "x".repeat(29 * 1024);
    fx["docs/official/data-conventions.md"] = Array.from({ length: 260 }, (_, i) => `row ${i}`).join("\n");
    withFixture(fx, (dir) => {
      const { errors } = checkDocs(dir);
      assert.ok(errors.some((e) => e.includes("line count 225 exceeds budget 220")));
      assert.ok(errors.some((e) => e.includes("byte size") && e.includes("i18n.md")));
      assert.ok(!errors.some((e) => e.includes("data-conventions.md")));
    });
  });

  it("rejects paths escaping repository root across links, backticks, and tree entries", () => {
    const fx = validRepoFixture();
    fx["docs/official/architecture/core.md"] = [
      "Escape link: [root](/etc/hosts) and [up](../../../../../../../../tmp)",
      "Escape backtick: `packages/../../../../../../../../tmp`",
    ].join("\n");
    fx["docs/official/project-structure.md"] = [
      "# Project Structure",
      "```",
      "spherse/",
      "├── packages/",
      "│   ├── core/",
      "│   └── app/",
      "├── services/",
      "│   └── cloud/",
      "├── scripts/",
      "│   └── check-docs.mjs",
      "└── ../../outside",
      "```",
    ].join("\n");
    withFixture(fx, (dir) => {
      const { errors } = checkDocs(dir);
      assert.ok(errors.some((e) => e.includes('relative link escapes repository root "/etc/hosts"')));
      assert.ok(errors.some((e) => e.includes("referenced path escapes repository root")));
      assert.ok(errors.some((e) => e.includes('tree path escapes repository root "../../outside"')));
    });
  });

  it("fails loudly when required source-of-truth files or docs are missing, and catches coverage/section drift", () => {
    const fx = validRepoFixture();
    delete fx["packages/contracts/src/rpc-methods.ts"];
    delete fx["docs/official/project-structure.md"];
    fx["docs/official/architecture/frontend.md"] = [
      "当前 99 个无关表述",
      "## feature 组织",
      "当前 2 个：",
      "- `chat` / `settings`",
    ].join("\n");
    fx["docs/official/architecture/index.md"] = "| `core` | core |\n";
    fx["docs/official/glossary.md"] = "| 能力插件（Component） | 共 99 个 | [cap](architecture/capabilities.md) |\n";
    withFixture(fx, (dir) => {
      const { errors } = checkDocs(dir);
      assert.ok(errors.some((e) => e.includes('required file missing "docs/official/project-structure.md"')));
      assert.ok(errors.some((e) => e.includes("required RPC source missing")));
      assert.ok(errors.some((e) => e.includes("index.md: missing package table row for `app`")));
      assert.ok(errors.some((e) => e.includes("index.md: missing service table row for `services/cloud`")));
      assert.ok(errors.some((e) => e.includes("glossary builtin plugins drift")));
      assert.ok(!errors.some((e) => e.includes("frontend features drift")));
    });
  });

  it("catches missing tree coverage, empty tree, and rpc README group count drift", () => {
    const fx = validRepoFixture();
    fx["docs/official/project-structure.md"] = "# Empty\n```\nspherse/\n```\n";
    fx["packages/rpc/README.md"] = "| `./methods` | 9 个基座方法组（8 个项目级 + 1 个宿主级） |\n";
    withFixture(fx, (dir) => {
      const { errors } = checkDocs(dir);
      assert.ok(errors.some((e) => e.includes("failed to parse any entries from directory tree")));
      assert.ok(errors.some((e) => e.includes("packages/rpc/README.md: RPC group count drift")));
    });
  });
});
