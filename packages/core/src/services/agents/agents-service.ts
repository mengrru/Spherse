import matter from "gray-matter";
import { Service, type Context, type Events } from "../../cordis.js";
import { PROJECT_META_DIR, type AgentProfile } from "../../types.js";
import { loggerOf, type Logger } from "../../logger.js";
import { basename, join } from "../../utils/paths.js";
import { uuid } from "../../utils/random.js";
import { NotFoundError, ValidationError } from "../../errors.js";
import { AgentStore } from "../../store/agent-store.js";
import { AgentProfileStore, assertSafeSlug } from "../../store/agent-profile.js";
import { buildAgentDirName, deriveAgentSlugBase } from "../../store/agent-slug.js";
import type { AgentMcpConfig } from "../../store/mcp-config.js";
import { LIST_LIMIT, MAX_CORE_CHARS, SEARCH_LIMIT, type MemoryEntry, type MemoryEntryPatch } from "../../store/memory-port.js";
import type { SessionChangePayload } from "../../store/session-port.js";
import type { ProjectStorageOptions } from "../../store/storage-port.js";
import type { FsPort } from "../../store/fs-port.js";
import type { FileWriteMutex } from "../../utils/file-write-mutex.js";
import type { ProjectService } from "../project/project-service.js";

type Observation = "agent/created" | "agent/updated" | "agent/delete-completed" | "session/updated";
type Broadcast = "agent/deleted" | "agent/config-changed";

type ObservationArgs = Parameters<Events[Observation]>;
type BroadcastArgs = Parameters<Events[Broadcast]>;

export type AgentDeleteDrain = (agentId: string) => Promise<void> | void;

export interface AgentMemoryView {
  enabled: boolean;
  core: string;
  coreLimit: number;
}

export class AgentsService extends Service {
  static inject = ["project", "sessionStore", "memoryStore"];

  private readonly home: Context;
  private readonly project: ProjectService;
  private readonly fsPort: FsPort;
  private readonly storage: ProjectStorageOptions;
  private readonly fileWriteMutex: FileWriteMutex;
  private readonly logger: Logger;
  private readonly stores: Map<string, AgentStore> = new Map();
  private deleteDrains: ReadonlyArray<AgentDeleteDrain> = [];
  private readonly forwardSessionChange = (payload: SessionChangePayload): void => {
    this.observe("session/updated", payload);
  };

  constructor(ctx: Context) {
    super(ctx, "agents");
    this.home = ctx;
    this.project = ctx.project;
    this.fsPort = ctx.project.fsPort;
    this.storage = ctx.project.storage;
    this.fileWriteMutex = ctx.project.fileWriteMutex;
    this.logger = loggerOf(ctx);
  }

  async [Service.init](): Promise<void> {
    this.home.effect(() => () => this.closeAll());
    await this.loadAgents();
  }

  private async loadAgents(): Promise<void> {
    let entries;
    try {
      entries = await this.fsPort.readdir(join(PROJECT_META_DIR, "agents"));
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory) continue;
      const relAgentDir = join(PROJECT_META_DIR, "agents", entry.name);
      const profileStore = new AgentProfileStore(
        this.fsPort,
        join(relAgentDir, "profile.md"),
        entry.name,
      );
      const profile = await profileStore.read();
      if (!profile) continue;

      const store = new AgentStore(
        profile.id,
        this.fsPort,
        relAgentDir,
        this.storage,
        this.fileWriteMutex,
        this.logger,
        this.forwardSessionChange,
      );
      await store.open();
      this.stores.set(profile.id, store);
    }

    this.home.logger.info("agents loaded: %d", this.stores.size);
  }

  private closeAll(): void {
    for (const store of this.stores.values()) {
      store.close();
    }
    this.stores.clear();
  }

  private require(agentId: string): AgentStore {
    const store = this.stores.get(agentId);
    if (!store) throw new NotFoundError(`Agent "${agentId}" not found`);
    return store;
  }

  private observe(name: Observation, ...args: ObservationArgs): void {
    void this.home
      .parallel(this.project, name, ...args)
      .catch((err: unknown) => {
        this.home.logger.error(err);
      });
  }

  private async broadcast(name: Broadcast, ...args: BroadcastArgs): Promise<void> {
    try {
      await this.home.parallel(this.project, name, ...args);
    } catch (err) {
      this.home.logger.warn(err);
    }
  }

  list(): AgentProfile[] {
    return [...this.stores.values()]
      .map((a) => a.getProfile())
      .sort((a, b) => (typeof b.createdAt === "number" ? b.createdAt : 0) - (typeof a.createdAt === "number" ? a.createdAt : 0));
  }

  get(agentId: string): AgentStore | undefined {
    return this.stores.get(agentId);
  }

  getProfile(agentId: string): AgentProfile | null {
    const store = this.stores.get(agentId);
    return store ? store.getProfile() : null;
  }

  private async readAgentDirNames(): Promise<Set<string>> {
    const taken = new Set<string>();
    for (const store of this.stores.values()) {
      taken.add(basename(store.getRelAgentDir()));
    }
    const entries = await this.fsPort.readdir(join(PROJECT_META_DIR, "agents")).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory) taken.add(entry.name);
    }
    return taken;
  }

  async create(slugBase: string | undefined, content: string, themeContent?: string): Promise<AgentProfile> {
    const { data, content: body } = matter(content);
    if (typeof data.name !== "string") {
      throw new ValidationError("agent profile name is required");
    }

    const id = uuid();
    const createdAt = typeof data.createdAt === "number" ? data.createdAt : Date.now();
    const frontmatter = { ...data, id, createdAt };
    const serialized = matter.stringify(body, frontmatter);

    const base = deriveAgentSlugBase(slugBase?.trim() ? slugBase : data.name);
    const dirName = buildAgentDirName(base, id, await this.readAgentDirNames());
    assertSafeSlug(dirName);
    const relAgentDir = join(PROJECT_META_DIR, "agents", dirName);
    await this.fsPort.mkdirp(relAgentDir);
    await this.fsPort.writeFile(join(relAgentDir, "profile.md"), serialized);

    if (themeContent !== undefined) {
      await this.fsPort.writeFile(join(relAgentDir, "theme.css"), themeContent);
    }

    const store = new AgentStore(
      id,
      this.fsPort,
      relAgentDir,
      this.storage,
      this.fileWriteMutex,
      this.logger,
      this.forwardSessionChange,
    );
    await store.open();
    this.stores.set(id, store);
    this.home.logger.info("agent created: %s (%s)", id, dirName);
    this.observe("agent/created", store.getProfile());
    return store.getProfile();
  }

  async update(agentId: string, content: string, themeContent?: string): Promise<AgentProfile> {
    const store = this.require(agentId);
    const profile = await store.saveProfile(content);
    if (themeContent !== undefined) {
      await store.profile.saveTheme(themeContent);
    }
    this.observe("agent/updated", profile);
    return profile;
  }

  async updateFrontmatter(
    agentId: string,
    mutate: (data: Record<string, unknown>) => void,
  ): Promise<AgentProfile> {
    const store = this.require(agentId);
    const profile = await store.mutateProfileFrontmatter(mutate);
    this.observe("agent/updated", profile);
    return profile;
  }

  async updateMcp(
    agentId: string,
    config: { servers: ReadonlyArray<Record<string, unknown>> },
  ): Promise<AgentMcpConfig> {
    const store = this.require(agentId);
    const normalized = await store.mcp.saveConfig(config);
    this.observe("agent/updated", store.getProfile());
    await this.broadcast("agent/config-changed", agentId, "mcp");
    return normalized;
  }

  beforeDelete(drain: AgentDeleteDrain): () => void {
    const dispose = this.ctx.effect(() => {
      this.deleteDrains = [...this.deleteDrains, drain];
      return () => {
        this.deleteDrains = this.deleteDrains.filter((registered) => registered !== drain);
      };
    });
    return () => {
      void dispose();
    };
  }

  async delete(agentId: string): Promise<void> {
    const store = this.stores.get(agentId);
    if (!store) return;

    for (const drain of this.deleteDrains) {
      await drain(agentId);
    }
    await this.broadcast("agent/deleted", agentId);
    store.close();
    await this.fsPort.rm(store.getRelAgentDir(), { recursive: true });
    this.stores.delete(agentId);
    this.home.logger.info("agent deleted: %s", agentId);
    this.observe("agent/delete-completed", agentId);
  }

  async getRawContent(agentId: string): Promise<string | null> {
    const store = this.stores.get(agentId);
    if (!store) return null;
    return store.profile.getRawContent();
  }

  async getTheme(agentId: string): Promise<string> {
    const store = this.stores.get(agentId);
    if (!store) return "";
    return store.profile.getTheme();
  }

  async saveTheme(agentId: string, content: string): Promise<void> {
    const store = this.require(agentId);
    await store.profile.saveTheme(content);
  }

  async getMcp(agentId: string): Promise<AgentMcpConfig> {
    const store = this.require(agentId);
    return store.mcp.getConfig();
  }

  async getMemory(agentId: string): Promise<AgentMemoryView> {
    const store = this.require(agentId);
    return {
      enabled: store.getProfile().memory?.enabled === true,
      core: await store.memory.getCore(),
      coreLimit: MAX_CORE_CHARS,
    };
  }

  async updateMemory(
    agentId: string,
    input: { enabled?: boolean; core?: string },
  ): Promise<AgentMemoryView> {
    const store = this.require(agentId);

    if (input.core !== undefined && input.core.length > MAX_CORE_CHARS) {
      throw new ValidationError(`core memory exceeds ${MAX_CORE_CHARS} characters`);
    }

    if (input.enabled !== undefined) {
      const current = store.getProfile().memory?.enabled === true;
      if (input.enabled !== current) {
        await this.updateFrontmatter(agentId, (data) => {
          const existing =
            data.memory && typeof data.memory === "object" && !Array.isArray(data.memory)
              ? (data.memory as Record<string, unknown>)
              : {};
          data.memory = { ...existing, enabled: input.enabled };
        });
      }
    }

    if (input.core !== undefined) {
      await store.memory.saveCore(input.core);
    }

    return this.getMemory(agentId);
  }

  listMemoryEntries(agentId: string, query?: string): MemoryEntry[] {
    const store = this.require(agentId);
    const q = query?.trim();
    return q ? store.memory.search(q, SEARCH_LIMIT) : store.memory.list(LIST_LIMIT);
  }

  updateMemoryEntry(agentId: string, entryId: string, patch: MemoryEntryPatch): MemoryEntry {
    const store = this.require(agentId);
    return store.memory.update(entryId, patch);
  }

  deleteMemoryEntry(agentId: string, entryId: string): void {
    const store = this.require(agentId);
    store.memory.deleteEntry(entryId);
  }
}

declare module "cordis" {
  interface Context {
    agents: AgentsService;
  }
}
