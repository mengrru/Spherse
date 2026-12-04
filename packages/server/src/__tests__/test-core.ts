import { createAgentHost, type AgentHost, type OpenProjectHandle, type ProjectRunConfig } from "@spherse/core";
import { createProject } from "@spherse/core/node";
import {
  attachProjectRpc,
  closeProject,
  projectMethodIndex,
  type ProjectChatHub,
  type RpcRegistry,
} from "@spherse/rpc/registry";
import { projectRpcChannels, projectRpcConfig, projectRpcGroups } from "../rpc/groups.js";
import { createDispatcher, silentLogger, type ResultFrame } from "./rpc-test-support.js";

export type TestAgentHost = AgentHost;
export type TestProjectHandle = OpenProjectHandle;

export const inertHub: ProjectChatHub = {
  startDetachedRun: async () => {},
  closeRuntime: () => {},
};

export interface TestProject {
  root: string;
  host: AgentHost;
  handle: OpenProjectHandle;
  projectId: string;
  rpc: RpcRegistry;
  chatHub: ProjectChatHub;
  dispatch(method: string, params?: Record<string, unknown>): Promise<ResultFrame>;
  call(method: string, params?: Record<string, unknown>): Promise<ResultFrame>;
}

export interface OpenTestProjectOptions {
  projectName?: string;
  runConfig?: ProjectRunConfig;
  chatHub?: ProjectChatHub;
}

export async function openTestProject(
  root: string,
  options: OpenTestProjectOptions = {},
): Promise<TestProject> {
  const host = await createAgentHost();
  const chatHub = options.chatHub ?? inertHub;
  let handle: OpenProjectHandle | undefined;
  try {
    handle = await createProject(host.ctx, {
      projectRoot: root,
      projectName: options.projectName,
      runConfig: options.runConfig,
    });
    const rpc = await attachProjectRpc(handle, {
      chatHub,
      groups: projectRpcGroups,
      channels: projectRpcChannels,
      config: projectRpcConfig,
    });
    const projectId = handle.project.projectId;
    const dispatcher = createDispatcher({
      appMethods: new Map(),
      projectMethods: projectMethodIndex(projectRpcGroups),
      resolveProject: (id) => (id === projectId ? rpc : undefined),
    });
    return {
      root,
      host,
      handle,
      projectId,
      rpc,
      chatHub,
      dispatch: dispatcher.dispatch,
      call: (method, params = {}) => dispatcher.dispatch(method, { projectId, ...params }),
    };
  } catch (err) {
    await handle?.fiber.dispose();
    await host.dispose();
    throw err;
  }
}

export async function closeTestProject(project: TestProject): Promise<void> {
  await closeProject(project.handle, project.chatHub, silentLogger);
  await project.host.dispose();
}
