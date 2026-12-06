import path from "node:path";
import { expect } from "vitest";
import type { Component, MemoryService, OpenProjectHandle, TriggerService } from "@spherse/core";
import type { RpcServerFrame } from "@spherse/contracts";
import { RpcDispatcher } from "../../../host/index.js";
import {
  attachProjectRpc,
  projectMethodIndex,
  type AnyRpcGroup,
  type ProjectChatHub,
  type RpcRegistry,
} from "../../../registry/index.js";
import {
  TEST_AGENT_PROFILE,
  closeRealProject,
  inertHub,
  openRealProject,
  silentLogger,
  type RealProject,
} from "../../registry-test-support.js";

export type AgentProfile = NonNullable<ReturnType<OpenProjectHandle["agents"]["getProfile"]>>;
export type TriggerEntry = NonNullable<Awaited<ReturnType<TriggerService["get"]>>>;
export type TriggerLogEntry = NonNullable<Awaited<ReturnType<TriggerService["getRecentLogs"]>>>[number];

export interface ResultFrame {
  type: "result";
  id: number;
  ok: boolean;
  data?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export const conn = { chatAttachment: () => undefined };

export interface GroupedProject extends RealProject {
  projectId: string;
  rpc: RpcRegistry;
  dispatch(method: string, params?: Record<string, unknown>): Promise<ResultFrame>;
  call(method: string, params?: Record<string, unknown>): Promise<ResultFrame>;
}

export interface OpenGroupedProjectOptions {
  groups: ReadonlyArray<AnyRpcGroup>;
  chatHub?: ProjectChatHub;
  config?: object;
  plugins?: Component[] | ((builtin: readonly Component[]) => Component[]);
  scripted?: boolean;
}

export async function openGroupedProject(options: OpenGroupedProjectOptions): Promise<GroupedProject> {
  const project = await openRealProject({
    ...(options.plugins !== undefined ? { plugins: options.plugins } : {}),
    ...(options.scripted ? { scripted: true } : {}),
  });
  let rpc: RpcRegistry;
  try {
    rpc = await attachProjectRpc(project.handle, {
      chatHub: options.chatHub ?? inertHub,
      groups: options.groups,
      ...(options.config !== undefined ? { config: options.config } : {}),
    });
  } catch (err) {
    await closeRealProject(project);
    throw err;
  }
  const projectId = project.handle.project.projectId;
  const dispatcher = new RpcDispatcher({
    appMethods: new Map(),
    projectMethods: projectMethodIndex(options.groups),
    resolveProject: (id) => (id === projectId ? rpc : undefined),
    logger: silentLogger,
  });
  let nextId = 0;
  const dispatch = async (method: string, params?: Record<string, unknown>): Promise<ResultFrame> => {
    const id = (nextId += 1);
    const frames: RpcServerFrame[] = [];
    await dispatcher.dispatchCall(
      { type: "call", id, method, ...(params === undefined ? {} : { params }) },
      (frame) => frames.push(frame),
      conn,
    );
    expect(frames).toHaveLength(1);
    return frames[0] as ResultFrame;
  };
  const call = (method: string, params: Record<string, unknown> = {}): Promise<ResultFrame> =>
    dispatch(method, { projectId, ...params });
  return { ...project, projectId, rpc, dispatch, call };
}

export function projectPool() {
  const projects: GroupedProject[] = [];
  return {
    async open(options: OpenGroupedProjectOptions): Promise<GroupedProject> {
      const project = await openGroupedProject(options);
      projects.push(project);
      return project;
    },
    async closeAll(): Promise<void> {
      for (const project of projects.splice(0)) await closeRealProject(project);
    },
  };
}

export interface PluginRemoval {
  readonly removed: Component[];
  plugins(builtin: readonly Component[]): Component[];
}

export function withoutPlugins(...names: string[]): PluginRemoval {
  const removed: Component[] = [];
  const isRemoved = (component: Component): boolean => names.includes(component.name ?? "");
  return {
    removed,
    plugins: (builtin) => {
      for (const component of builtin) {
        if (isRemoved(component)) removed.push(component);
      }
      return builtin.filter((component) => !isRemoved(component));
    },
  };
}

export function expectMethodMissing(frame: ResultFrame, method: string): void {
  expect(frame).toEqual({
    type: "result",
    id: expect.any(Number),
    ok: false,
    error: { code: -32601, message: `Method not found: ${method}` },
  });
}

export async function createAgent(
  project: GroupedProject,
  content = TEST_AGENT_PROFILE,
  themeContent?: string,
): Promise<AgentProfile> {
  return project.handle.agents.create("group-agent", content, themeContent);
}

export async function createSession(project: GroupedProject, agentId: string, title?: string): Promise<string> {
  return project.handle.sessions.createSession(agentId, undefined, title);
}

export function dataOf<T>(frame: ResultFrame): T {
  expect(frame).toMatchObject({ ok: true });
  return frame.data as T;
}

export function agentDir(project: GroupedProject, profile: AgentProfile): string {
  return path.join(project.root, path.posix.dirname(profile.filePath));
}

export function serviceOf<T>(project: GroupedProject, name: string): T {
  const service = project.handle.ctx.get(name);
  if (service === undefined) throw new Error(`service "${name}" is not registered in this project`);
  return service as T;
}

export const memoryOf = (project: GroupedProject): MemoryService => serviceOf<MemoryService>(project, "memory");
export const triggersOf = (project: GroupedProject): TriggerService =>
  serviceOf<TriggerService>(project, "triggers");
