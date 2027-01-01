import path from "node:path";
import { nanoid } from "nanoid";
import { createProject } from "@spherse/core/node";
import type { Context, Logger, OpenProjectHandle } from "@spherse/core";
import {
  attachProjectRpc,
  closeProject,
  type AnyRpcChannel,
  type AnyRpcGroup,
  type ProjectChatHub,
  type RpcRegistry,
} from "@spherse/rpc/registry";
import type { RunConfigFanout } from "@spherse/rpc/model-settings";

export interface ProjectRecord {
  readonly projectId: string;
  readonly handle: OpenProjectHandle;
  readonly rpc: RpcRegistry;
}

export interface ProjectInfo {
  id: string;
  name: string;
  rootPath: string;
  lastOpened?: string;
}

export interface RegisterOptions {
  lastOpened?: string;
}

export interface ProjectRegistryOptions<Extra extends object = object> {
  host: Context;
  chatHub: ProjectChatHub;
  fanout: RunConfigFanout;
  groups: ReadonlyArray<AnyRpcGroup>;
  channels?: ReadonlyArray<AnyRpcChannel>;
  config?: Extra;
  onProjectRemoved?: (projectId: string) => void;
  onProjectUpdated?: (info: ProjectInfo) => void | Promise<void>;
}

export class ProjectRegistry<Extra extends object = object> {
  private readonly projects = new Map<string, ProjectRecord>();
  private readonly pending = new Map<string, Promise<ProjectRecord>>();
  private readonly lastOpenedMap = new Map<string, string>();
  private readonly removing = new Map<string, Promise<void>>();
  private readonly logger: Logger;
  private readonly host: Context;
  private readonly chatHub: ProjectChatHub;
  private readonly fanout: RunConfigFanout;
  private readonly groups: ReadonlyArray<AnyRpcGroup>;
  private readonly channels: ReadonlyArray<AnyRpcChannel> | undefined;
  private readonly config: Extra | undefined;
  private readonly onProjectRemoved: ((projectId: string) => void) | undefined;
  private readonly onProjectUpdated: ((info: ProjectInfo) => void | Promise<void>) | undefined;

  constructor(logger: Logger, options: ProjectRegistryOptions<Extra>) {
    this.logger = logger;
    this.host = options.host;
    this.chatHub = options.chatHub;
    this.fanout = options.fanout;
    this.groups = options.groups;
    this.channels = options.channels;
    this.config = options.config;
    this.onProjectRemoved = options.onProjectRemoved;
    this.onProjectUpdated = options.onProjectUpdated;
  }

  async register(projectRoot: string, options?: RegisterOptions): Promise<ProjectRecord> {
    const resolvedRoot = path.resolve(projectRoot);

    const removal = this.removing.get(resolvedRoot);
    if (removal) await removal;

    for (const record of this.projects.values()) {
      if (record.handle.project.rootPath === resolvedRoot) {
        if (options?.lastOpened) {
          this.lastOpenedMap.set(record.projectId, options.lastOpened);
        }
        return record;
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

  private async doRegister(resolvedRoot: string, options?: RegisterOptions): Promise<ProjectRecord> {
    const handle = await createProject(this.host, {
      projectRoot: resolvedRoot,
      runConfig: this.fanout.defaults(),
    });
    let rpc: RpcRegistry;
    let projectId: string;
    try {
      rpc = await attachProjectRpc<Extra>(handle, {
        chatHub: this.chatHub,
        groups: this.groups,
        channels: this.channels,
        config: this.config,
      });
      projectId = handle.project.projectId;
      if (this.projects.has(projectId)) {
        const newId = nanoid(8);
        await handle.project.regenerateProjectId(newId);
        this.logger.warn(
          { originalId: projectId, newId, projectRoot: resolvedRoot },
          "project id conflict, regenerated for duplicate directory",
        );
        projectId = newId;
      }
    } catch (err) {
      await handle.fiber.dispose();
      throw err;
    }
    const record: ProjectRecord = Object.freeze({ projectId, handle, rpc });
    this.projects.set(projectId, record);
    if (options?.lastOpened) {
      this.lastOpenedMap.set(projectId, options.lastOpened);
    }
    if (this.onProjectUpdated && typeof handle.ctx?.on === "function") {
      const callback = this.onProjectUpdated;
      handle.ctx.on("project/updated", async () => {
        if (this.projects.get(projectId) !== record) return;
        const info = this.getInfo(projectId);
        if (!info) return;
        await callback(info);
      });
    }
    return record;
  }

  get(projectId: string): ProjectRecord | undefined {
    return this.projects.get(projectId);
  }

  has(projectId: string): boolean {
    return this.projects.has(projectId);
  }

  list(): string[] {
    return [...this.projects.keys()];
  }

  records(): ProjectRecord[] {
    return [...this.projects.values()];
  }

  listInfo(): ProjectInfo[] {
    const result: ProjectInfo[] = [];
    for (const [id, record] of this.projects) {
      const rootPath = record.handle.project.rootPath;
      const lastOpened = this.lastOpenedMap.get(id);
      result.push({ id, name: record.handle.project.getName(), rootPath, lastOpened });
    }
    result.sort((a, b) => {
      const ta = a.lastOpened ?? "";
      const tb = b.lastOpened ?? "";
      return tb.localeCompare(ta);
    });
    return result;
  }

  getInfo(projectId: string): ProjectInfo | undefined {
    const record = this.projects.get(projectId);
    if (!record) return undefined;
    const rootPath = record.handle.project.rootPath;
    const lastOpened = this.lastOpenedMap.get(projectId);
    return { id: projectId, name: record.handle.project.getName(), rootPath, lastOpened };
  }

  setLastOpened(projectId: string, lastOpened: string): void {
    if (!this.projects.has(projectId)) return;
    this.lastOpenedMap.set(projectId, lastOpened);
  }

  async remove(projectId: string): Promise<void> {
    const record = this.projects.get(projectId);
    if (!record) return;
    const root = record.handle.project.rootPath;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    this.removing.set(root, barrier);
    try {
      await this.doRemove(projectId, record);
    } finally {
      releaseBarrier();
      if (this.removing.get(root) === barrier) {
        this.removing.delete(root);
      }
    }
  }

  private async doRemove(projectId: string, record: ProjectRecord): Promise<void> {
    this.projects.delete(projectId);
    this.lastOpenedMap.delete(projectId);
    this.onProjectRemoved?.(projectId);
    await closeProject(record.handle, this.chatHub, this.logger);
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
}
