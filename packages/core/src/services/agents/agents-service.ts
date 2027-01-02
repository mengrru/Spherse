import { parseFrontmatter, stringifyFrontmatter } from "../../utils/frontmatter.js";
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
import type { SessionChangePayload } from "../../store/session-port.js";
import type { SessionStoreFactory } from "../../store/storage-port.js";
import type { FsPort } from "../../store/fs-port.js";
import type { FileWriteMutex } from "../../utils/file-write-mutex.js";
import type { ProjectService } from "../project/project-service.js";

type Observation = "agent/created" | "agent/updated" | "agent/delete-completed" | "session/updated";
type Broadcast = "agent/deleted" | "agent/config-changed";

type ObservationArgs = Parameters<Events[Observation]>;
type BroadcastArgs = Parameters<Events[Broadcast]>;

export type AgentDeleteDrain = (agentId: string) => Promise<void> | void;

export class AgentsService extends Service {
  static inject = ["project", "sessionStore"];

  private readonly home: Context;
  private readonly project: ProjectService;
  private readonly fsPort: FsPort;
  private readonly sessionStoreFactory: SessionStoreFactory;
  private readonly fileWriteMutex: FileWriteMutex;
  private readonly logger: Logger;
  private readonly stores: Map<string, AgentStore> = new Map();
  private deleteDrains: ReadonlyArray<AgentDeleteDrain> = [];
  private mutationChain: Promise<unknown> = Promise.resolve();
  private readonly forwardSessionChange = (payload: SessionChangePayload): void => {
    this.observe("session/updated", payload);
  };

  constructor(ctx: Context) {
    super(ctx, "agents");
    this.home = ctx;
    this.project = ctx.project;
    this.fsPort = ctx.project.fsPort;
    this.sessionStoreFactory = ctx.sessionStore;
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
      if (!entry.isDirectory || entry.isSymbolicLink) continue;
      const relAgentDir = join(PROJECT_META_DIR, "agents", entry.name);
      const profileStore = new AgentProfileStore(
        this.fsPort,
        join(relAgentDir, "profile.md"),
        entry.name,
        this.fileWriteMutex,
      );
      const profile = await profileStore.read();
      if (!profile) continue;

      const store = new AgentStore(
        profile.id,
        this.fsPort,
        relAgentDir,
        this.sessionStoreFactory,
        this.fileWriteMutex,
        this.logger,
        this.forwardSessionChange,
      );
      await store.open();
      this.stores.set(profile.id, store);
    }

    this.home.logger.info("agents loaded: %d", this.stores.size);
  }

  private async closeAll(): Promise<void> {
    const stores = [...this.stores.values()];
    this.stores.clear();
    await Promise.allSettled(stores.map((store) => store.close()));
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

  private enqueueMutation<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutationChain.then(fn, fn);
    this.mutationChain = next.catch(() => undefined);
    return next;
  }

  async create(slugBase: string | undefined, content: string, themeContent?: string): Promise<AgentProfile> {
    return this.enqueueMutation(async () => {
      const { data, content: body } = parseFrontmatter(content);
      if (typeof data.name !== "string") {
        throw new ValidationError("agent profile name is required");
      }

      const id = uuid();
      const createdAt = typeof data.createdAt === "number" ? data.createdAt : Date.now();
      const frontmatter = { ...data, id, createdAt };
      const serialized = stringifyFrontmatter(body, frontmatter);

      const base = deriveAgentSlugBase(slugBase?.trim() ? slugBase : data.name);
      const dirName = buildAgentDirName(base, id, await this.readAgentDirNames());
      assertSafeSlug(dirName);
      const relAgentDir = join(PROJECT_META_DIR, "agents", dirName);
      await this.fsPort.mkdirp(relAgentDir);
      await this.fileWriteMutex.run(join(relAgentDir, "profile.md"), () =>
        this.fsPort.writeFile(join(relAgentDir, "profile.md"), serialized),
      );

      if (themeContent !== undefined) {
        await this.fileWriteMutex.run(join(relAgentDir, "theme.css"), () =>
          this.fsPort.writeFile(join(relAgentDir, "theme.css"), themeContent),
        );
      }

      const store = new AgentStore(
        id,
        this.fsPort,
        relAgentDir,
        this.sessionStoreFactory,
        this.fileWriteMutex,
        this.logger,
        this.forwardSessionChange,
      );
      await store.open();
      this.stores.set(id, store);
      this.home.logger.info("agent created: %s (%s)", id, dirName);
      this.observe("agent/created", store.getProfile());
      return store.getProfile();
    });
  }

  async update(agentId: string, content: string, themeContent?: string): Promise<AgentProfile> {
    return this.enqueueMutation(async () => {
      const store = this.require(agentId);
      const profile = await store.saveProfile(content);
      if (themeContent !== undefined) {
        await store.profile.saveTheme(themeContent);
      }
      this.observe("agent/updated", profile);
      return profile;
    });
  }

  async updateFrontmatter(
    agentId: string,
    mutate: (data: Record<string, unknown>) => void,
  ): Promise<AgentProfile> {
    return this.enqueueMutation(async () => {
      const store = this.require(agentId);
      const profile = await store.mutateProfileFrontmatter(mutate);
      this.observe("agent/updated", profile);
      return profile;
    });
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
    return this.enqueueMutation(async () => {
      const store = this.stores.get(agentId);
      if (!store) return;

      for (const drain of this.deleteDrains) {
        await drain(agentId);
      }
      await this.broadcast("agent/deleted", agentId);
      await store.close();
      await this.fsPort.rm(store.getRelAgentDir(), { recursive: true });
      this.stores.delete(agentId);
      this.home.logger.info("agent deleted: %s", agentId);
      this.observe("agent/delete-completed", agentId);
    });
  }

  async reconcileFromDisk(): Promise<{ added: string[]; updated: string[]; removed: string[] }> {
    return this.enqueueMutation(async () => {
      const added: string[] = [];
      const updated: string[] = [];
      const removed: string[] = [];

      const diskById = new Map<string, { relAgentDir: string; profile: AgentProfile }>();
      let entries: Awaited<ReturnType<FsPort["readdir"]>> = [];
      try {
        entries = await this.fsPort.readdir(join(PROJECT_META_DIR, "agents"));
      } catch {
        entries = [];
      }

      entries = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

      for (const entry of entries) {
        if (!entry.isDirectory || entry.isSymbolicLink) continue;
        const relAgentDir = join(PROJECT_META_DIR, "agents", entry.name);
        const profileStore = new AgentProfileStore(
          this.fsPort,
          join(relAgentDir, "profile.md"),
          entry.name,
          this.fileWriteMutex,
        );
        const profile = await profileStore.read();
        if (!profile) continue;
        if (!diskById.has(profile.id)) {
          diskById.set(profile.id, { relAgentDir, profile });
        }
      }

      for (const [agentId, existingStore] of [...this.stores.entries()]) {
        if (diskById.has(agentId)) continue;
        for (const drain of this.deleteDrains) {
          await drain(agentId);
        }
        await this.broadcast("agent/deleted", agentId);
        await existingStore.close();
        this.stores.delete(agentId);
        removed.push(agentId);
        this.observe("agent/delete-completed", agentId);
      }

      for (const [agentId, { relAgentDir, profile }] of diskById.entries()) {
        const existingStore = this.stores.get(agentId);
        if (!existingStore) {
          const store = new AgentStore(
            agentId,
            this.fsPort,
            relAgentDir,
            this.sessionStoreFactory,
            this.fileWriteMutex,
            this.logger,
            this.forwardSessionChange,
          );
          await store.open();
          this.stores.set(agentId, store);
          added.push(agentId);
          this.observe("agent/created", store.getProfile());
          continue;
        }

        const prevProfile = existingStore.getProfile();
        if (existingStore.getRelAgentDir() !== relAgentDir) {
          for (const drain of this.deleteDrains) {
            await drain(agentId);
          }
          await existingStore.close();
          const movedStore = new AgentStore(
            agentId,
            this.fsPort,
            relAgentDir,
            this.sessionStoreFactory,
            this.fileWriteMutex,
            this.logger,
            this.forwardSessionChange,
          );
          await movedStore.open();
          this.stores.set(agentId, movedStore);
          updated.push(agentId);
          this.observe("agent/updated", movedStore.getProfile());
          continue;
        }

        const reloaded = await existingStore.reloadProfile();
        const nextProfile = reloaded ?? profile;
        if (JSON.stringify(prevProfile) !== JSON.stringify(nextProfile)) {
          updated.push(agentId);
          this.observe("agent/updated", nextProfile);
        }
      }

      return { added, updated, removed };
    });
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
}

declare module "cordis" {
  interface Context {
    agents: AgentsService;
  }
}
