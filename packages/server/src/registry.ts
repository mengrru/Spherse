import path from "node:path";
import { nanoid } from "nanoid";
import { createProject } from "@spherse/core/node";
import { createProjectRuntime } from "@spherse/core";
import type {
  ProjectRuntime,
  ProjectManager,
  SessionManager,
  TriggerManager,
  Logger,
  ProviderCatalogItem,
  SamplingParams,
  ThinkingLevel,
} from "@spherse/core";
import type { HostContext, ModelsHandle } from "@spherse/core/host";

type ProviderCatalog = Record<string, ProviderCatalogItem>;

export interface ProjectContext {
  runtime: ProjectRuntime;
  projectId: string;
}

export type ProjectContextCompat = ProjectContext & {
  readonly projectManager: ProjectManager;
  readonly sessionRuntime: SessionManager;
  readonly triggerManager: TriggerManager;
  readonly host: HostContext;
};

export interface ProjectInfo {
  id: string;
  name: string;
  rootPath: string;
  lastOpened?: string;
}

export interface RegisterOptions {
  lastOpened?: string;
}

export interface ProjectRegistryOptions {
  host: HostContext;
  models: ModelsHandle;
  defaultModel?: string;
  sampling?: SamplingParams;
  thinkingLevel?: ThinkingLevel;
  onRuntimeRemoved?: (runtime: SessionManager) => void;
}

export class ProjectRegistry {
  private projects = new Map<string, ProjectContextCompat>();
  private pending = new Map<string, Promise<ProjectContextCompat>>();
  private lastOpenedMap = new Map<string, string>();
  private readonly removing = new Map<string, Promise<void>>();
  private readonly onRuntimeRemoved?: (runtime: SessionManager) => void;
  private logger: Logger;
  private readonly host: HostContext;
  private readonly models: ModelsHandle;
  private defaultModel?: string;
  private sampling?: SamplingParams;
  private thinkingLevel?: ThinkingLevel;

  constructor(logger: Logger, options: ProjectRegistryOptions) {
    this.logger = logger;
    this.host = options.host;
    this.models = options.models;
    this.defaultModel = options.defaultModel;
    this.sampling = options.sampling;
    this.thinkingLevel = options.thinkingLevel;
    this.onRuntimeRemoved = options.onRuntimeRemoved;
  }

  getSupportedProviders(): ProviderCatalog {
    return this.models.getSupportedProviders();
  }

  getImageSupportedProviders(): ProviderCatalog {
    return this.models.getImageSupportedProviders();
  }

  async register(projectRoot: string, options?: RegisterOptions): Promise<ProjectContextCompat> {
    const resolvedRoot = path.resolve(projectRoot);

    const removal = this.removing.get(resolvedRoot);
    if (removal) await removal;

    for (const ctx of this.projects.values()) {
      if (ctx.runtime.projectManager.getRootPath() === resolvedRoot) {
        if (options?.lastOpened) {
          this.lastOpenedMap.set(ctx.projectId, options.lastOpened);
        }
        return ctx;
      }
    }

    const existing = this.pending.get(resolvedRoot);
    if (existing) return existing;

    const promise = this.doRegister(resolvedRoot, options);
    this.pending.set(resolvedRoot, promise);
    try {
      return await promise;
    } finally {
      this.pending.delete(resolvedRoot);
    }
  }

  private async doRegister(resolvedRoot: string, options?: RegisterOptions): Promise<ProjectContextCompat> {
    const handle = await createProject(this.host, {
      projectRoot: resolvedRoot,
      runConfig: {
        defaultModel: this.defaultModel,
        sampling: this.sampling,
        thinkingLevel: this.thinkingLevel,
      },
    });
    const runtime = createProjectRuntime(handle);

    let projectId = runtime.projectId;
    if (this.projects.has(projectId)) {
      const newId = nanoid(8);
      await runtime.projectManager.regenerateProjectId(newId);
      this.logger.warn(
        { originalId: projectId, newId, projectRoot: resolvedRoot },
        "project id conflict, regenerated for duplicate directory",
      );
      projectId = newId;
    }

    const ctx: ProjectContextCompat = Object.freeze({
      runtime,
      projectId,
      get projectManager() {
        return runtime.projectManager;
      },
      get sessionRuntime() {
        return runtime.sessionRuntime;
      },
      get triggerManager() {
        return runtime.triggerManager;
      },
      get host() {
        return runtime.host;
      },
    });
    this.projects.set(projectId, ctx);
    if (options?.lastOpened) {
      this.lastOpenedMap.set(projectId, options.lastOpened);
    }
    return ctx;
  }

  get(projectId: string): ProjectContextCompat | undefined {
    return this.projects.get(projectId);
  }

  has(projectId: string): boolean {
    return this.projects.has(projectId);
  }

  list(): string[] {
    return [...this.projects.keys()];
  }

  listInfo(): ProjectInfo[] {
    const result: ProjectInfo[] = [];
    for (const [id, ctx] of this.projects) {
      const rootPath = ctx.runtime.projectManager.getRootPath();
      const lastOpened = this.lastOpenedMap.get(id);
      result.push({ id, name: path.basename(rootPath), rootPath, lastOpened });
    }
    result.sort((a, b) => {
      const ta = a.lastOpened ?? "";
      const tb = b.lastOpened ?? "";
      return tb.localeCompare(ta);
    });
    return result;
  }

  getInfo(projectId: string): ProjectInfo | undefined {
    const ctx = this.projects.get(projectId);
    if (!ctx) return undefined;
    const rootPath = ctx.runtime.projectManager.getRootPath();
    const lastOpened = this.lastOpenedMap.get(projectId);
    return { id: projectId, name: path.basename(rootPath), rootPath, lastOpened };
  }

  setLastOpened(projectId: string, lastOpened: string): void {
    if (!this.projects.has(projectId)) return;
    this.lastOpenedMap.set(projectId, lastOpened);
  }

  async remove(projectId: string): Promise<void> {
    const ctx = this.projects.get(projectId);
    if (!ctx) return;
    const root = ctx.runtime.projectManager.getRootPath();
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    this.removing.set(root, barrier);
    try {
      await this.doRemove(projectId, ctx);
    } finally {
      releaseBarrier();
      if (this.removing.get(root) === barrier) {
        this.removing.delete(root);
      }
    }
  }

  private async doRemove(projectId: string, ctx: ProjectContextCompat): Promise<void> {
    this.projects.delete(projectId);
    this.lastOpenedMap.delete(projectId);
    try {
      this.onRuntimeRemoved?.(ctx.sessionRuntime);
    } catch (err) {
      this.logger.error({ err, projectId }, "runtime removal observer failed");
    }
    await ctx.runtime.shutdown();
  }

  async removeAll(): Promise<void> {
    const ids = this.list();
    const results = await Promise.allSettled(ids.map((id) => this.remove(id)));
    for (const [i, result] of results.entries()) {
      if (result.status === "rejected") {
        this.logger.error({ projectId: ids[i], err: result.reason }, "failed to remove project");
      }
    }
  }

  setDefaultModel(model: string | undefined): void {
    this.defaultModel = model;
    for (const ctx of this.projects.values()) {
      try {
        ctx.runtime.sessionRuntime.setDefaultModel(model);
      } catch (err) {
        this.logger.error({ err }, "failed to update default model for project");
      }
    }
  }

  setSampling(sampling: SamplingParams | undefined): void {
    this.sampling = sampling;
    for (const ctx of this.projects.values()) {
      try {
        ctx.runtime.sessionRuntime.setSampling(sampling);
      } catch (err) {
        this.logger.error({ err }, "failed to update sampling for project");
      }
    }
  }

  setThinkingLevel(thinkingLevel: ThinkingLevel | undefined): void {
    this.thinkingLevel = thinkingLevel;
    for (const ctx of this.projects.values()) {
      try {
        ctx.runtime.sessionRuntime.setThinkingLevel(thinkingLevel);
      } catch (err) {
        this.logger.error({ err }, "failed to update thinking level for project");
      }
    }
  }
}
