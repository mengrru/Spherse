import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Component } from "../../cordis.js";
import { PROJECT_SERVICES } from "../../host/open-project.js";
import type { Logger } from "../../logger.js";
import { NodeFsPort } from "../../node/node-fs-port.js";
import { loadExternalPlugins, PLUGINS_REL_DIR } from "../../node/plugin-loader.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

interface Captured {
  level: string;
  args: unknown[];
}

function createCapturingLogger(captured: Captured[]): Logger {
  const record =
    (level: string) =>
    (...args: unknown[]): void => {
      captured.push({ level, args });
    };
  const logger: Logger = {
    level: "debug",
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
    debug: record("debug"),
    trace: () => undefined,
    fatal: record("fatal"),
    child: () => logger,
  };
  return logger;
}

function makeProject(withPluginsDir = true): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "plugins-loader-"));
  dirs.push(root);
  if (withPluginsDir) fs.mkdirSync(path.join(root, ".spherse", "plugins"), { recursive: true });
  return root;
}

function writePlugin(root: string, dir: string, files: Record<string, string>): void {
  const pluginDir = path.join(root, ".spherse", "plugins", dir);
  fs.mkdirSync(pluginDir, { recursive: true });
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(pluginDir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

const manifest = (name: string, main = "index.mjs"): string =>
  JSON.stringify({ name, version: "1.0.0", main });

const GOOD_PLUGIN = `export default {
  name: "good-plugin",
  inject: ["project"],
  apply(ctx) {
    ctx.on("agent/tools", (_scope, tools) => {
      tools.push({ name: "plugin_tool" });
    });
  },
};
`;

const BUILTIN: readonly Component[] = [{ name: "fs", apply: () => undefined }];

async function load(root: string, builtin: readonly Component[] = BUILTIN) {
  const captured: Captured[] = [];
  const result = await loadExternalPlugins({
    projectRoot: root,
    fsPort: new NodeFsPort(root),
    logger: createCapturingLogger(captured),
    builtin,
  });
  return {
    ...result,
    warns: captured.filter((entry) => entry.level === "warn"),
  };
}

const warnText = (entry: Captured): string => JSON.stringify(entry.args);

describe("loadExternalPlugins", () => {
  it("returns empty when the plugins directory does not exist", async () => {
    const root = makeProject(false);
    const result = await load(root);
    expect(result.plugins).toEqual([]);
    expect(result.report).toEqual({ loaded: [], skipped: [] });
    expect(result.warns).toEqual([]);
  });

  it("ignores entries that are not directories", async () => {
    const root = makeProject();
    fs.writeFileSync(path.join(root, ".spherse", "plugins", "notes.txt"), "x");
    const result = await load(root);
    expect(result.report).toEqual({ loaded: [], skipped: [] });
    expect(result.warns).toEqual([]);
  });

  it("loads a well-formed plugin and records its manifest name", async () => {
    const root = makeProject();
    writePlugin(root, "good", { "manifest.json": manifest("good"), "index.mjs": GOOD_PLUGIN });
    const result = await load(root);

    expect(result.report).toEqual({ loaded: ["good"], skipped: [] });
    expect(result.warns).toEqual([]);
    expect(result.plugins).toHaveLength(1);
    const plugin = result.plugins[0] as { name?: string; inject?: unknown; apply?: unknown };
    expect(plugin.name).toBe("good-plugin");
    expect(plugin.inject).toEqual(["project"]);
    expect(typeof plugin.apply).toBe("function");
  });

  it("accepts function and class components without depending on their function names", async () => {
    const root = makeProject();
    writePlugin(root, "named-function", {
      "manifest.json": manifest("fn-a"),
      "index.mjs": "export default function namedPlugin(ctx) { ctx.on('agent/tools', () => {}); }\n",
    });
    writePlugin(root, "named-class", {
      "manifest.json": manifest("cls-a"),
      "index.mjs": "export default class MyPlugin { constructor(ctx) { ctx.on('agent/tools', () => {}); } }\n",
    });
    writePlugin(root, "anonymous", {
      "manifest.json": manifest("anon"),
      "index.mjs": "export default (ctx) => { ctx.on('agent/tools', () => {}); };\n",
    });
    const result = await load(root);

    expect(result.report).toEqual({ loaded: ["anon", "cls-a", "fn-a"], skipped: [] });
    expect(result.plugins.map((plugin) => typeof plugin)).toEqual(["function", "function", "function"]);
  });

  it("reports object components without a name by their manifest name", async () => {
    const root = makeProject();
    writePlugin(root, "unnamed", {
      "manifest.json": manifest("manifest-name"),
      "index.mjs": "export default { apply() {} };\n",
    });
    const result = await load(root);
    expect(result.report.loaded).toEqual(["manifest-name"]);
  });

  it("validates the manifest strictly instead of coercing values", async () => {
    const root = makeProject();
    writePlugin(root, "numeric-name", {
      "manifest.json": JSON.stringify({ name: 123, version: "1.0.0", main: "index.mjs" }),
    });
    writePlugin(root, "padded-name", {
      "manifest.json": manifest("padded"),
      "index.mjs": "export default { name: 'padded', apply() {} };\n",
    });
    writePlugin(root, "unknown-fields", {
      "manifest.json": JSON.stringify({ name: "unknown-fields", version: "1.0.0", main: "index.mjs", extra: true }),
      "index.mjs": "export default { name: 'unknown-fields', apply() {} };\n",
    });
    const result = await load(root);

    expect(result.report.loaded).toEqual(["padded", "unknown-fields"]);
    expect(result.report.skipped).toMatchObject([{ dir: "numeric-name", stage: "manifest" }]);
    expect((result.report.skipped[0]!.error as Error).message).toBe('Expected string at /name');
  });

  it("skips plugins with a missing or invalid manifest", async () => {
    const root = makeProject();
    writePlugin(root, "no-manifest", { "index.mjs": GOOD_PLUGIN });
    writePlugin(root, "missing-name", { "manifest.json": JSON.stringify({ version: "1.0.0", main: "index.mjs" }) });
    writePlugin(root, "empty-main", { "manifest.json": manifest("empty-main", "") });
    writePlugin(root, "bad-json", { "manifest.json": "{ not json" });
    writePlugin(root, "bad-engines", {
      "manifest.json": JSON.stringify({ name: "bad-engines", version: "1.0.0", main: "index.mjs", engines: { spherse: 1 } }),
    });
    const result = await load(root);

    expect(result.plugins).toEqual([]);
    expect(result.report.skipped.map((entry) => entry.dir)).toEqual([
      "bad-engines",
      "bad-json",
      "empty-main",
      "missing-name",
      "no-manifest",
    ]);
    expect(result.report.skipped.every((entry) => entry.stage === "manifest")).toBe(true);
    expect(result.report.skipped.every((entry) => entry.error instanceof Error)).toBe(true);
    expect(result.warns).toHaveLength(5);
    for (const entry of result.warns) expect(warnText(entry)).toContain('"stage":"manifest"');
  });

  it("accepts an optional engines.spherse string", async () => {
    const root = makeProject();
    writePlugin(root, "engines", {
      "manifest.json": JSON.stringify({
        name: "engines",
        version: "1.0.0",
        main: "index.mjs",
        engines: { spherse: ">=0.1" },
      }),
      "index.mjs": "export default { name: 'engines-plugin', apply() {} };\n",
    });
    const result = await load(root);
    expect(result.report).toEqual({ loaded: ["engines"], skipped: [] });
  });

  it("skips plugins whose main escapes the plugin directory", async () => {
    const root = makeProject();
    fs.writeFileSync(path.join(root, "outside.mjs"), GOOD_PLUGIN);
    fs.writeFileSync(path.join(root, ".spherse", "plugins", "sibling.mjs"), GOOD_PLUGIN);
    writePlugin(root, "escape-up", { "manifest.json": manifest("escape-up", "../../outside.mjs") });
    writePlugin(root, "escape-sibling", { "manifest.json": manifest("escape-sibling", "../sibling.mjs") });
    writePlugin(root, "escape-absolute", { "manifest.json": manifest("escape-absolute", "/tmp/outside.mjs") });
    const result = await load(root);

    expect(result.plugins).toEqual([]);
    expect(result.report.skipped.map((entry) => [entry.dir, entry.stage])).toEqual([
      ["escape-absolute", "path-escape"],
      ["escape-sibling", "path-escape"],
      ["escape-up", "path-escape"],
    ]);
    expect(result.report.skipped[0]!.error).toBeInstanceOf(Error);
    expect((result.report.skipped[0]!.error as Error).message).toContain("escapes plugin directory");
    expect(result.warns).toHaveLength(3);
  });

  it("accepts a main that resolves inside the plugin directory", async () => {
    const root = makeProject();
    writePlugin(root, "nested", {
      "manifest.json": manifest("nested", "dist/../lib/index.mjs"),
      "lib/index.mjs": "export default { name: 'nested-plugin', apply() {} };\n",
    });
    const result = await load(root);
    expect(result.report).toEqual({ loaded: ["nested"], skipped: [] });
  });

  it("skips plugins whose main cannot be imported", async () => {
    const root = makeProject();
    writePlugin(root, "missing-main", { "manifest.json": manifest("missing-main", "index.mjs") });
    writePlugin(root, "throwing", {
      "manifest.json": manifest("throwing"),
      "index.mjs": "throw new Error('plugin module exploded');\n",
    });
    writePlugin(root, "bad-syntax", {
      "manifest.json": manifest("bad-syntax"),
      "index.mjs": "export default { name: , };\n",
    });
    const result = await load(root);

    expect(result.plugins).toEqual([]);
    expect(result.report.skipped.map((entry) => entry.dir).sort()).toEqual(["bad-syntax", "missing-main", "throwing"]);
    expect(result.report.skipped.every((entry) => entry.stage === "import")).toBe(true);
    expect(
      result.report.skipped.find((entry) => entry.dir === "throwing")!.error,
    ).toMatchObject({ message: "plugin module exploded" });
    expect(result.warns).toHaveLength(3);
  });

  it("skips plugins whose default export is not a cordis Component", async () => {
    const cases: Array<{ dir: string; source: string; name: string }> = [
      { dir: "no-default", source: "export const plugin = { apply() {} };\n", name: "no-default" },
      { dir: "null-default", source: "export default null;\n", name: "null-default" },
      { dir: "string-default", source: "export default 'plugin';\n", name: "string-default" },
      { dir: "array-default", source: "export default [{ apply() {} }];\n", name: "array-default" },
      { dir: "no-apply", source: "export default { name: 'no-apply' };\n", name: "no-apply" },
      { dir: "apply-not-fn", source: "export default { name: 'apply-not-fn', apply: 'nope' };\n", name: "apply-not-fn" },
      { dir: "name-number", source: "export default { name: 123, apply() {} };\n", name: "name-number" },
      { dir: "name-empty", source: "export default { name: '   ', apply() {} };\n", name: "name-empty" },
      { dir: "inject-string", source: "export default { name: 'inject-string', inject: 'project', apply() {} };\n", name: "inject-string" },
      { dir: "inject-number", source: "export default { name: 'inject-number', inject: 1, apply() {} };\n", name: "inject-number" },
      { dir: "inject-mixed", source: "export default { name: 'inject-mixed', inject: ['project', 1], apply() {} };\n", name: "inject-mixed" },
    ];
    const root = makeProject();
    for (const { dir, source } of cases) {
      writePlugin(root, dir, { "manifest.json": manifest(dir), "index.mjs": source });
    }
    const result = await load(root);

    expect(result.plugins).toEqual([]);
    expect(result.report.skipped.map((entry) => entry.dir).sort()).toEqual(cases.map((c) => c.dir).sort());
    expect(result.report.skipped.every((entry) => entry.stage === "shape")).toBe(true);
    expect(result.warns).toHaveLength(cases.length);
  });

  it("skips plugins that inject a service outside the allowlist", async () => {
    const root = makeProject();
    const cases: Array<{ dir: string; inject: string }> = [
      { dir: "unknown-array", inject: "['nope']" },
      { dir: "unknown-object", inject: "{ nope: {} }" },
      { dir: "builtin-logger", inject: "['logger']" },
      { dir: "session-scope", inject: "['session']" },
      { dir: "empty-name", inject: "['']" },
      { dir: "mixed", inject: "{ project: {}, models: {}, nope: {} }" },
    ];
    for (const { dir, inject } of cases) {
      writePlugin(root, dir, {
        "manifest.json": manifest(dir),
        "index.mjs": `export default { name: '${dir}', inject: ${inject}, apply() {} };\n`,
      });
    }
    const result = await load(root);

    expect(result.plugins).toEqual([]);
    expect(result.report.skipped.map((entry) => entry.dir).sort()).toEqual(cases.map((c) => c.dir).sort());
    expect(result.report.skipped.every((entry) => entry.stage === "allowlist")).toBe(true);
    expect(
      result.report.skipped.find((entry) => entry.dir === "mixed")!.error,
    ).toMatchObject({ message: 'inject declares a service outside the allowlist: nope' });
    expect(result.warns).toHaveLength(cases.length);
  });

  it("accepts the app models service and every project service in both inject forms", async () => {
    for (const service of ["models", ...PROJECT_SERVICES]) {
      const root = makeProject();
      writePlugin(root, "allowed", {
        "manifest.json": manifest("allowed"),
        "index.mjs": `export default { name: 'inject-${service}', inject: ['${service}'], apply() {} };\n`,
      });
      const arrayForm = await load(root);
      expect(arrayForm.report, `array form ${service}`).toEqual({ loaded: ["allowed"], skipped: [] });

      fs.rmSync(path.join(root, ".spherse", "plugins", "allowed"), { recursive: true, force: true });
      writePlugin(root, "allowed", {
        "manifest.json": manifest("allowed"),
        "index.mjs": `export default { name: 'inject-${service}', inject: { ${service}: {} }, apply() {} };\n`,
      });
      const objectForm = await load(root);
      expect(objectForm.report, `object form ${service}`).toEqual({ loaded: ["allowed"], skipped: [] });
    }
  });

  it("accepts an absent inject declaration", async () => {
    const root = makeProject();
    writePlugin(root, "no-inject", {
      "manifest.json": manifest("no-inject"),
      "index.mjs": "export default { name: 'no-inject', inject: [], apply() {} };\n",
    });
    writePlugin(root, "undefined-inject", {
      "manifest.json": manifest("undefined-inject"),
      "index.mjs": "export default { name: 'undefined-inject', inject: undefined, apply() {} };\n",
    });
    const result = await load(root);
    expect(result.report.loaded).toEqual(["no-inject", "undefined-inject"]);
  });

  it("skips plugins whose component name collides with a builtin plugin", async () => {
    const root = makeProject();
    writePlugin(root, "shadow", {
      "manifest.json": manifest("my-own-fs"),
      "index.mjs": "export default { name: 'fs', apply() {} };\n",
    });
    const result = await load(root);

    expect(result.plugins).toEqual([]);
    expect(result.report.skipped).toHaveLength(1);
    expect(result.report.skipped[0]).toMatchObject({ dir: "shadow", stage: "name-conflict" });
    expect((result.report.skipped[0]!.error as Error).message).toBe(
      "plugin name conflicts with an existing plugin: fs",
    );
    expect(result.warns).toHaveLength(1);
    expect(warnText(result.warns[0]!)).toContain('"stage":"name-conflict"');
  });

  it("skips plugins whose manifest name collides with a builtin plugin", async () => {
    const root = makeProject();
    writePlugin(root, "shadow", {
      "manifest.json": manifest("fs"),
      "index.mjs": "export default { name: 'my-own-fs', apply() {} };\n",
    });
    const result = await load(root);

    expect(result.plugins).toEqual([]);
    expect(result.report.skipped).toMatchObject([
      {
        dir: "shadow",
        stage: "name-conflict",
        error: expect.objectContaining({ message: "plugin name conflicts with an existing plugin: fs" }),
      },
    ]);
  });

  it("keeps the first plugin when two external plugins share a component name, scanning in directory order", async () => {
    const root = makeProject();
    const source = "export default { name: 'dup', apply() {} };\n";
    writePlugin(root, "zeta", { "manifest.json": manifest("zeta"), "index.mjs": source });
    writePlugin(root, "alpha", { "manifest.json": manifest("alpha"), "index.mjs": source });
    const result = await load(root);

    expect(result.report.loaded).toEqual(["alpha"]);
    expect(result.report.skipped).toMatchObject([
      {
        dir: "zeta",
        stage: "name-conflict",
        error: expect.objectContaining({ message: "plugin name conflicts with an existing plugin: dup" }),
      },
    ]);
  });

  it("keeps the first plugin when two external plugins share a manifest name", async () => {
    const root = makeProject();
    writePlugin(root, "zeta", {
      "manifest.json": manifest("dup"),
      "index.mjs": "export default { name: 'zeta-plugin', apply() {} };\n",
    });
    writePlugin(root, "alpha", {
      "manifest.json": manifest("dup"),
      "index.mjs": "export default { name: 'alpha-plugin', apply() {} };\n",
    });
    const result = await load(root);

    expect(result.report.loaded).toEqual(["dup"]);
    expect(result.report.skipped).toMatchObject([
      {
        dir: "zeta",
        stage: "name-conflict",
        error: expect.objectContaining({ message: "plugin name conflicts with an existing plugin: dup" }),
      },
    ]);
  });

  it("does not see builtin plugins that were not passed in", async () => {
    const root = makeProject();
    writePlugin(root, "shadow", {
      "manifest.json": manifest("shadow"),
      "index.mjs": "export default { name: 'fs', apply() {} };\n",
    });
    const result = await load(root, []);
    expect(result.report.loaded).toEqual(["shadow"]);
  });

  it("scans a custom plugins directory", async () => {
    const root = makeProject(false);
    fs.mkdirSync(path.join(root, ".agents", "plugins", "good"), { recursive: true });
    fs.writeFileSync(path.join(root, ".agents", "plugins", "good", "manifest.json"), manifest("good"));
    fs.writeFileSync(path.join(root, ".agents", "plugins", "good", "index.mjs"), GOOD_PLUGIN);
    const captured: Captured[] = [];
    const result = await loadExternalPlugins({
      projectRoot: root,
      fsPort: new NodeFsPort(root),
      logger: createCapturingLogger(captured),
      builtin: BUILTIN,
      relDir: ".agents/plugins",
    });
    expect(result.report).toEqual({ loaded: ["good"], skipped: [] });
    expect(PLUGINS_REL_DIR).toBe(".spherse/plugins");
  });
});
