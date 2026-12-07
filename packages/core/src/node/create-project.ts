import type { Component, Context } from "../cordis.js";
import {
  BUILTIN_PROJECT_PLUGINS,
  openProject,
  type OpenProjectHandle,
  type PluginLoadReport,
  type ProjectRunConfig,
} from "../host/open-project.js";
import { loggerOf } from "../logger.js";
import { loadExternalPlugins } from "./plugin-loader.js";
import { createNodeStorage } from "./platform-storage.js";
import { runCommandPlugin } from "./run-command-plugin.js";
import { migrateProjectSqliteStores } from "./sqlite-migrator.js";

export interface CreateProjectOptions {
  projectName?: string;
  runConfig?: ProjectRunConfig;
  plugins?: Component[] | ((builtin: readonly Component[]) => Component[]);
}

const NODE_BUILTIN_PLUGINS: readonly Component[] = [runCommandPlugin, ...BUILTIN_PROJECT_PLUGINS];

type PluginsOption = CreateProjectOptions["plugins"];

function resolvePlugins(plugins: PluginsOption, external: readonly Component[]): NonNullable<PluginsOption> {
  if (Array.isArray(plugins)) return plugins;
  if (typeof plugins === "function") {
    return () => [...plugins(NODE_BUILTIN_PLUGINS), ...external];
  }
  return [...NODE_BUILTIN_PLUGINS, ...external];
}

export async function createProject(
  app: Context,
  options: { projectRoot: string } & CreateProjectOptions,
): Promise<OpenProjectHandle> {
  await migrateProjectSqliteStores(options.projectRoot, loggerOf(app));
  const storage = createNodeStorage(options.projectRoot);
  let external: Component[] = [];
  let pluginLoadReport: PluginLoadReport | undefined;
  if (!Array.isArray(options.plugins)) {
    const loaded = await loadExternalPlugins({
      projectRoot: options.projectRoot,
      fsPort: storage.fsPort,
      logger: loggerOf(app),
      builtin: NODE_BUILTIN_PLUGINS,
    });
    external = loaded.plugins;
    pluginLoadReport = loaded.report;
  }
  const plugins = resolvePlugins(options.plugins, external);
  return openProject(app, { ...options, plugins, storage, pluginLoadReport });
}
