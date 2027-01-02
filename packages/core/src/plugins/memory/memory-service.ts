import { Service, type Context } from "../../cordis.js";
import { NotFoundError, ValidationError } from "../../errors.js";
import { loggerOf, type Logger } from "../../logger.js";
import type { AgentsService } from "../../services/agents/agents-service.js";
import type { AgentStore } from "../../store/agent-store.js";
import type { FsPort } from "../../store/fs-port.js";
import type { FileWriteMutex } from "../../utils/file-write-mutex.js";
import {
  LIST_LIMIT,
  MAX_CORE_CHARS,
  SEARCH_LIMIT,
  type MemoryEntry,
  type MemoryEntryPatch,
  type MemoryStorePort,
} from "../../store/memory-port.js";
import type { MemoryStoreFactory } from "../../store/storage-port.js";

export interface AgentMemoryView {
  enabled: boolean;
  core: string;
  coreLimit: number;
}

export class MemoryService extends Service {
  static inject = ["agents", "project", "memoryStore"];

  private readonly home: Context;
  private readonly agents: AgentsService;
  private readonly memoryStoreFactory: MemoryStoreFactory;
  private readonly fsPort: FsPort;
  private readonly fileWriteMutex: FileWriteMutex;
  private readonly logger: Logger;
  private readonly stores = new Map<string, MemoryStorePort>();
  private readonly retiring = new Set<string>();
  private disposed = false;

  constructor(ctx: Context) {
    super(ctx, "memory");
    this.home = ctx;
    this.agents = ctx.agents;
    this.memoryStoreFactory = ctx.memoryStore;
    this.fsPort = ctx.project.fsPort;
    this.fileWriteMutex = ctx.project.fileWriteMutex;
    this.logger = loggerOf(ctx);
    ctx.effect(() => () => this.closeAll());
    this.agents.beforeDelete((agentId) => this.discard(agentId));
    ctx.on("agent/delete-completed", (agentId) => {
      this.retiring.delete(agentId);
    });
    ctx.on("agent/created", (profile) => {
      this.retiring.delete(profile.id);
    });
    ctx.on("agent/updated", (profile) => {
      this.retiring.delete(profile.id);
    });
  }

  private requireAgent(agentId: string): AgentStore {
    if (this.disposed) throw new NotFoundError("Memory service is disposed");
    if (this.retiring.has(agentId)) {
      throw new NotFoundError(`Agent "${agentId}" not found: its deletion has started`);
    }
    const store = this.agents.get(agentId);
    if (!store) throw new NotFoundError(`Agent "${agentId}" not found`);
    return store;
  }

  private storeOf(agentId: string): MemoryStorePort {
    let store = this.stores.get(agentId);
    if (!store) {
      store = this.memoryStoreFactory({
        relAgentDir: this.requireAgent(agentId).getRelAgentDir(),
        logger: this.logger,
        fsPort: this.fsPort,
        fileWriteMutex: this.fileWriteMutex,
      });
      this.stores.set(agentId, store);
    }
    return store;
  }

  async reloadAgent(agentId: string): Promise<void> {
    const store = this.stores.get(agentId);
    if (!store) return;
    this.stores.delete(agentId);
    try {
      await store.close();
    } catch (err) {
      this.home.logger.error(err, "failed to close the memory store during reload of agent %s", agentId);
    }
  }

  private async discard(agentId: string): Promise<void> {
    this.retiring.add(agentId);
    const store = this.stores.get(agentId);
    if (!store) return;
    this.stores.delete(agentId);
    try {
      await store.close();
    } catch (err) {
      this.home.logger.error(err, "failed to close the memory store of agent %s", agentId);
    }
  }

  private async closeAll(): Promise<void> {
    this.disposed = true;
    await Promise.allSettled([...this.stores.keys()].map((agentId) => this.discard(agentId)));
  }

  async get(agentId: string): Promise<AgentMemoryView> {
    const store = this.storeOf(agentId);
    return {
      enabled: this.agents.getProfile(agentId)?.memory?.enabled === true,
      core: await store.getCore(),
      coreLimit: MAX_CORE_CHARS,
    };
  }

  async update(agentId: string, input: { enabled?: boolean; core?: string }): Promise<AgentMemoryView> {
    this.requireAgent(agentId);

    if (input.core !== undefined && input.core.length > MAX_CORE_CHARS) {
      throw new ValidationError(`core memory exceeds ${MAX_CORE_CHARS} characters`);
    }

    if (input.enabled !== undefined) {
      const current = this.agents.getProfile(agentId)?.memory?.enabled === true;
      if (input.enabled !== current) {
        await this.agents.updateFrontmatter(agentId, (data) => {
          const existing =
            data.memory && typeof data.memory === "object" && !Array.isArray(data.memory)
              ? (data.memory as Record<string, unknown>)
              : {};
          data.memory = { ...existing, enabled: input.enabled };
        });
      }
    }

    if (input.core !== undefined) {
      await this.storeOf(agentId).saveCore(input.core);
    }

    return this.get(agentId);
  }

  async listEntries(agentId: string, query?: string): Promise<MemoryEntry[]> {
    const store = this.storeOf(agentId);
    const q = query?.trim();
    return q ? store.search(q, SEARCH_LIMIT) : store.list(LIST_LIMIT);
  }

  async updateEntry(agentId: string, entryId: string, patch: MemoryEntryPatch): Promise<MemoryEntry> {
    const store = this.storeOf(agentId);
    return store.update(entryId, patch);
  }

  async deleteEntry(agentId: string, entryId: string): Promise<void> {
    const store = this.storeOf(agentId);
    await store.deleteEntry(entryId);
  }

  async store(agentId: string): Promise<MemoryStorePort> {
    return this.storeOf(agentId);
  }
}

declare module "cordis" {
  interface Context {
    memory: MemoryService;
  }
}
