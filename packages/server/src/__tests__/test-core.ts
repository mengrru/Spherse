import { createAgentHost } from "@spherse/core/host";
import { createProject } from "@spherse/core/node";
import { createProjectRuntime, type ProjectRunConfig, type ProjectRuntime } from "@spherse/core";

export type TestAgentHost = Awaited<ReturnType<typeof createAgentHost>>;
export type TestProjectHandle = Awaited<ReturnType<typeof createProject>>;

export interface TestProject {
  root: string;
  host: TestAgentHost;
  handle: TestProjectHandle;
  runtime: ProjectRuntime;
}

export interface OpenTestProjectOptions {
  projectName?: string;
  runConfig?: ProjectRunConfig;
}

export async function openTestProject(
  root: string,
  options: OpenTestProjectOptions = {},
): Promise<TestProject> {
  const host = await createAgentHost();
  try {
    const handle = await createProject(host.ctx, {
      projectRoot: root,
      projectName: options.projectName,
      runConfig: options.runConfig,
    });
    return { root, host, handle, runtime: createProjectRuntime(handle) };
  } catch (err) {
    await host.dispose();
    throw err;
  }
}

export async function closeTestProject(project: TestProject): Promise<void> {
  await project.runtime.shutdown();
  await project.host.dispose();
}
