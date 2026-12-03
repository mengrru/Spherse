import type { Component, Context } from "../cordis.js";
import { openProject, type OpenProjectHandle, type ProjectRunConfig } from "../host/open-project.js";
import { createNodeStorage } from "./platform-storage.js";
import { runCommandPlugin } from "./run-command-plugin.js";

export interface CreateProjectOptions {
  projectName?: string;
  runConfig?: ProjectRunConfig;
  plugins?: Component[] | ((builtin: readonly Component[]) => Component[]);
}

export function createProject(
  app: Context,
  options: { projectRoot: string } & CreateProjectOptions,
): Promise<OpenProjectHandle> {
  const plugins =
    typeof options.plugins === "function"
      ? options.plugins
      : (options.plugins ?? ((builtin: readonly Component[]) => [runCommandPlugin, ...builtin]));
  return openProject(app, { ...options, plugins, storage: createNodeStorage(options.projectRoot) });
}
