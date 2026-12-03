import { type Component, type Context, type Fiber } from "../cordis.js";
import { AccessService } from "../services/access/access-service.js";
import { AgentsService } from "../services/agents/agents-service.js";
import { ProjectService } from "../services/project/project-service.js";
import { SessionsService } from "../services/sessions/sessions-service.js";
import type { RunConfig } from "../services/sessions/run-config.js";
import type { ProjectStorageOptions } from "../store/storage-port.js";
import { assertActive } from "./assert-active.js";
import { PLATFORM_SERVICES, PlatformStorageComponent } from "./platform-storage.js";
import { initPresets } from "./presets.js";
import { TOOL_PLUGINS } from "../plugins/group-tools.js";
import { SERVICE_PLUGINS } from "../plugins/group-services.js";

export const PROJECT_SERVICES = [
  ...PLATFORM_SERVICES,
  "project",
  "access",
  "agents",
  "sessions",
  "mcp",
  "triggers",
  "data",
] as const;

export const BUILTIN_PROJECT_PLUGINS: readonly Component[] = [...TOOL_PLUGINS, ...SERVICE_PLUGINS];

export type ProjectRunConfig = RunConfig;

export type PluginLoadStage =
  | "manifest"
  | "path-escape"
  | "import"
  | "shape"
  | "allowlist"
  | "name-conflict";

export interface SkippedPlugin {
  dir: string;
  stage: PluginLoadStage;
  error: unknown;
}

export interface PluginLoadReport {
  loaded: string[];
  skipped: SkippedPlugin[];
}

export interface OpenProjectOptions {
  projectRoot: string;
  projectName?: string;
  runConfig?: ProjectRunConfig;
  storage: ProjectStorageOptions;
  plugins?: Component[] | ((builtin: readonly Component[]) => Component[]);
  pluginLoadReport?: PluginLoadReport;
}

export interface ProjectHandles {
  project: ProjectService;
  access: AccessService;
  agents: AgentsService;
  sessions: SessionsService;
}

interface ProjectComponentConfig extends OpenProjectOptions {
  handles?: Partial<ProjectHandles>;
}

export interface OpenProjectHandle {
  ctx: Context;
  fiber: Fiber;
  project: ProjectService;
  access: AccessService;
  agents: AgentsService;
  sessions: SessionsService;
  deleteAgent(agentId: string): Promise<void>;
  pluginLoadReport?: PluginLoadReport;
}

export const ProjectComponent = {
  name: "project",
  async apply(ctx: Context, options: ProjectComponentConfig) {
    const storage = ctx.use(PlatformStorageComponent, options.storage);
    await storage;
    assertActive(storage);

    const projectFiber = ctx.use(ProjectService, {
      projectRoot: options.projectRoot,
      projectName: options.projectName,
      storage: options.storage,
    });
    await projectFiber;
    assertActive(projectFiber);

    const accessFiber = ctx.use(AccessService);
    await accessFiber;
    assertActive(accessFiber);

    const agentsFiber = ctx.use(AgentsService);
    await agentsFiber;
    assertActive(agentsFiber);

    const sessionsFiber = ctx.use(SessionsService, { runConfig: options.runConfig });
    await sessionsFiber;
    assertActive(sessionsFiber);

    const project = projectFiber.ctx.project;
    const access = accessFiber.ctx.access;
    const agents = agentsFiber.ctx.agents;
    const sessions = sessionsFiber.ctx.sessions;
    if (options.handles) {
      Object.assign(options.handles, { project, access, agents, sessions });
    }

    if (project.isNewProject) {
      await initPresets(ctx, project, agents);
    }

    const plugins =
      typeof options.plugins === "function"
        ? options.plugins(BUILTIN_PROJECT_PLUGINS)
        : (options.plugins ?? BUILTIN_PROJECT_PLUGINS);
    for (const plugin of plugins) {
      const fiber = ctx.use(plugin);
      await fiber;
      assertActive(fiber);
    }
  },
} satisfies Component;

async function deleteAgent(sessions: SessionsService, agents: AgentsService, agentId: string): Promise<void> {
  await sessions.evictAgent(agentId);
  await agents.delete(agentId);
}

export async function openProject(app: Context, options: OpenProjectOptions): Promise<OpenProjectHandle> {
  const handles: Partial<ProjectHandles> = {};
  const ctx = PROJECT_SERVICES.reduce((scope, name) => scope.isolate(name), app);
  const fiber = ctx.use(ProjectComponent, { ...options, handles });
  try {
    await fiber;
  } catch (err) {
    await fiber.dispose();
    throw err;
  }
  const { project, access, agents, sessions } = handles;
  if (!project || !access || !agents || !sessions) {
    await fiber.dispose();
    throw new Error("project component did not register its services");
  }
  return {
    ctx: fiber.ctx,
    fiber,
    project,
    access,
    agents,
    sessions,
    deleteAgent: (agentId) => deleteAgent(sessions, agents, agentId),
    ...(options.pluginLoadReport ? { pluginLoadReport: options.pluginLoadReport } : {}),
  };
}
