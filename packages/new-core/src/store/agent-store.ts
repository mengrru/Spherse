import matter from "gray-matter";
import type { AgentProfile } from "../types.js";
import { AgentProfileStore } from "./agent-profile.js";
import { TriggerStore } from "./trigger.js";
import { SkillStore } from "./skill.js";
import { McpConfigStore } from "./mcp-config.js";
import type { ProjectStorageOptions } from "./storage-port.js";
import type { FsPort } from "./fs-port.js";
import type { FileWriteMutex } from "../utils/file-write-mutex.js";
import { basename, join } from "../utils/paths.js";
import { type Logger, createSilentLogger } from "../logger.js";
import type { SessionChangePayload, SessionStorePort } from "./session-port.js";
import type { MemoryStorePort } from "./memory-port.js";

export class AgentStore {
  private relAgentDir: string;
  private agentId: string;
  private fsPort: FsPort;
  private _profile: AgentProfile | null = null;
  private _profileStore: AgentProfileStore;
  private _sessionStore: SessionStorePort | null = null;
  private _triggerStore: TriggerStore;
  private _skillStore: SkillStore | null = null;
  private _mcpStore: McpConfigStore | null = null;
  private _memoryStore: MemoryStorePort | null = null;
  private logger: Logger;

  constructor(
    agentId: string,
    fsPort: FsPort,
    relAgentDir: string,
    storage: ProjectStorageOptions,
    fileWriteMutex: FileWriteMutex,
    logger?: Logger,
    onSessionChange?: (payload: SessionChangePayload) => void,
  ) {
    this.agentId = agentId;
    this.fsPort = fsPort;
    this.relAgentDir = relAgentDir;
    this.logger = logger ?? createSilentLogger();
    this.fileWriteMutex = fileWriteMutex;
    this.onSessionChange = onSessionChange;
    this.storage = storage;
    this._profileStore = new AgentProfileStore(
      fsPort,
      join(relAgentDir, "profile.md"),
      basename(relAgentDir),
    );
    this._triggerStore = new TriggerStore(fsPort, relAgentDir, logger);
  }

  private readonly storage: ProjectStorageOptions;
  private fileWriteMutex: FileWriteMutex;
  private readonly onSessionChange?: (payload: SessionChangePayload) => void;

  async open(): Promise<AgentProfile> {
    const profile = await this._profileStore.read();
    if (!profile) throw new Error(`agent profile not found at ${this.relAgentDir}`);
    this._profile = profile;
    return profile;
  }

  /**
   * Save profile content to disk and refresh the in-memory cache (`_profile`).
   * Must be used instead of `_profileStore.save()` directly: `getProfile()` returns the cached
   * `_profile`, so without refreshing it here, subsequent reads (e.g. when creating a new session)
   * would return the stale pre-edit profile.
   */
  async saveProfile(content: string): Promise<AgentProfile> {
    return this.runProfileLocked(() => this.saveProfileUnlocked(content));
  }

  async mutateProfileFrontmatter(
    mutate: (data: Record<string, unknown>) => void,
  ): Promise<AgentProfile> {
    return this.runProfileLocked(async () => {
      const raw = await this._profileStore.getRawContent();
      const parsed = matter(raw);
      mutate(parsed.data as Record<string, unknown>);
      const serialized = matter.stringify(parsed.content, parsed.data);
      return this.saveProfileUnlocked(serialized);
    });
  }

  private async runProfileLocked<T>(fn: () => Promise<T>): Promise<T> {
    return this.fileWriteMutex.run(join(this.relAgentDir, "profile.md"), fn);
  }

  private async saveProfileUnlocked(content: string): Promise<AgentProfile> {
    const profile = await this._profileStore.save(content);
    this._profile = profile;
    return profile;
  }

  getProfile(): AgentProfile {
    if (!this._profile) throw new Error("AgentStore not opened");
    return this._profile;
  }

  getRelAgentDir(): string {
    return this.relAgentDir;
  }

  get profile(): AgentProfileStore {
    return this._profileStore;
  }

  get sessions(): SessionStorePort {
    if (!this._sessionStore) {
      this._sessionStore = this.storage.sessionStoreFactory({
        agentId: this.agentId,
        relAgentDir: this.relAgentDir,
        logger: this.logger,
        onSessionChange: this.onSessionChange,
      });
    }
    return this._sessionStore;
  }

  get triggers(): TriggerStore {
    return this._triggerStore;
  }

  get skills(): SkillStore {
    if (!this._skillStore) {
      this._skillStore = new SkillStore(
        this.fsPort,
        join(this.relAgentDir, "skills"),
        this.fileWriteMutex,
      );
    }
    return this._skillStore;
  }

  get mcp(): McpConfigStore {
    if (!this._mcpStore) {
      this._mcpStore = new McpConfigStore(
        this.fsPort,
        join(this.relAgentDir, "mcp.json"),
        this.logger,
      );
    }
    return this._mcpStore;
  }

  get memory(): MemoryStorePort {
    if (!this._memoryStore) {
      this._memoryStore = this.storage.memoryStoreFactory({
        relAgentDir: this.relAgentDir,
        logger: this.logger,
        fsPort: this.fsPort,
      });
    }
    return this._memoryStore;
  }

  close(): void {
    this._sessionStore?.close();
    this._memoryStore?.close();
  }
}
