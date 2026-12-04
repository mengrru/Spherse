import path from "node:path";
import { pathToFileURL } from "node:url";
import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { Component } from "../cordis.js";
import {
  PROJECT_SERVICES,
  type PluginLoadReport,
  type PluginLoadStage,
} from "../host/open-project.js";
import type { Logger } from "../logger.js";
import type { FsEntry, FsPort } from "../store/fs-port.js";
import { isPathInside } from "./os-path.js";

export const PLUGINS_REL_DIR = ".spherse/plugins";

const pluginManifestSchema = Type.Object({
  name: Type.String({ minLength: 1 }),
  version: Type.String({ minLength: 1 }),
  main: Type.String({ minLength: 1 }),
  engines: Type.Optional(
    Type.Object({
      spherse: Type.Optional(Type.String()),
    }),
  ),
});

type PluginManifest = Static<typeof pluginManifestSchema>;

const INJECTABLE_SERVICES: ReadonlySet<string> = new Set(["models", ...PROJECT_SERVICES]);

export interface LoadExternalPluginsOptions {
  projectRoot: string;
  fsPort: FsPort;
  logger: Logger;
  builtin: readonly Component[];
  relDir?: string;
}

export interface ExternalPluginLoadResult {
  plugins: Component[];
  report: PluginLoadReport;
}

function declaredName(component: Component): string | undefined {
  if (typeof component === "function") return undefined;
  const name = (component as { name?: unknown }).name;
  return typeof name === "string" && name.trim() !== "" ? name : undefined;
}

function builtinName(component: Component): string | undefined {
  return declaredName(component) ?? (typeof component === "function" ? component.name : undefined);
}

function describeShapeError(input: unknown): string | undefined {
  if (typeof input === "function") return undefined;
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return "default export must be a function, a class or an object with an apply() method";
  }
  const candidate = input as Record<string, unknown>;
  if (typeof candidate.apply !== "function") {
    return "object default export must have an apply() method";
  }
  if (candidate.name !== undefined && (typeof candidate.name !== "string" || candidate.name.trim() === "")) {
    return "name must be a non-empty string";
  }
  return undefined;
}

function injectedNames(inject: unknown): string[] | undefined {
  if (inject === undefined || inject === null) return [];
  if (Array.isArray(inject)) {
    return inject.every((name) => typeof name === "string") ? [...inject] : undefined;
  }
  if (typeof inject === "object") return Object.keys(inject);
  return undefined;
}

function parseManifest(raw: string): PluginManifest {
  const parsed: unknown = JSON.parse(raw);
  if (!Value.Check(pluginManifestSchema, parsed)) {
    const issue = [...Value.Errors(pluginManifestSchema, parsed)][0];
    throw new Error(
      issue ? `${issue.message} at ${issue.path}` : "manifest.json does not match the plugin manifest schema",
    );
  }
  return parsed;
}

function byName(a: { name: string }, b: { name: string }): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

export async function loadExternalPlugins(
  options: LoadExternalPluginsOptions,
): Promise<ExternalPluginLoadResult> {
  const { projectRoot, fsPort, logger, builtin } = options;
  const relDir = options.relDir ?? PLUGINS_REL_DIR;
  const plugins: Component[] = [];
  const report: PluginLoadReport = { loaded: [], skipped: [] };
  const taken = new Set(builtin.map(builtinName).filter((name): name is string => name !== undefined));

  let entries: FsEntry[];
  try {
    entries = await fsPort.readdir(relDir);
  } catch {
    return { plugins, report };
  }

  for (const entry of [...entries].sort(byName)) {
    if (!entry.isDirectory) continue;
    const skip = (stage: PluginLoadStage, error: unknown): void => {
      report.skipped.push({ dir: entry.name, stage, error });
      logger.warn({ plugin: entry.name, stage, err: error }, "external plugin skipped");
    };
    const pluginDirRel = `${relDir}/${entry.name}`;
    const pluginDirAbs = path.join(projectRoot, ...relDir.split("/"), entry.name);

    let manifest: PluginManifest;
    try {
      manifest = parseManifest(await fsPort.readFile(`${pluginDirRel}/manifest.json`));
    } catch (err) {
      skip("manifest", err);
      continue;
    }

    const mainAbs = path.resolve(pluginDirAbs, manifest.main);
    if (!isPathInside(pluginDirAbs, mainAbs)) {
      skip("path-escape", new Error(`manifest.main escapes plugin directory: ${manifest.main}`));
      continue;
    }

    let exported: unknown;
    try {
      exported = await import(pathToFileURL(mainAbs).href);
    } catch (err) {
      skip("import", err);
      continue;
    }

    const component = (exported as { default?: unknown } | undefined)?.default;
    const shapeError = describeShapeError(component);
    if (shapeError !== undefined) {
      skip("shape", new Error(component === undefined ? "module has no default export" : shapeError));
      continue;
    }

    const names = injectedNames((component as Component).inject);
    if (names === undefined) {
      skip("shape", new Error("inject must be an array of service names or an object keyed by service name"));
      continue;
    }
    const unknown = names.find((name) => !INJECTABLE_SERVICES.has(name));
    if (unknown !== undefined) {
      skip("allowlist", new Error(`inject declares a service outside the allowlist: ${unknown}`));
      continue;
    }

    const pluginNames = [manifest.name, declaredName(component as Component)].filter(
      (name): name is string => name !== undefined,
    );
    const conflict = pluginNames.find((name) => taken.has(name));
    if (conflict !== undefined) {
      skip("name-conflict", new Error(`plugin name conflicts with an existing plugin: ${conflict}`));
      continue;
    }
    for (const name of pluginNames) taken.add(name);
    plugins.push(component as Component);
    report.loaded.push(manifest.name);
  }

  return { plugins, report };
}
