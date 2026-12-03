import type { Component, Context } from "../cordis.js";
import { openProject, type OpenProjectHandle, type ProjectRunConfig } from "../host/open-project.js";
import { createNodeStorage } from "./platform-storage.js";

export interface CreateProjectOptions {
  projectName?: string;
  runConfig?: ProjectRunConfig;
  plugins?: Component[] | ((builtin: readonly Component[]) => Component[]);
}

export function createProject(
  app: Context,
  options: { projectRoot: string } & CreateProjectOptions,
): Promise<OpenProjectHandle> {
  return openProject(app, { ...options, storage: createNodeStorage(options.projectRoot) });
}
