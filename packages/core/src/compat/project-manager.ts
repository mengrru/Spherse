import { type Context, FIBER_STATE_CODE } from "../cordis.js";
import type { OpenProjectHandle } from "../host/open-project.js";
import type { AgentMemoryView, MemoryService } from "../plugins/memory/memory-service.js";
import type { AgentProfile, ChangelogEntry, SessionInfo, SkillDefinition } from "../types.js";
import type { FsPort } from "../store/fs-port.js";
import type { AgentMcpConfig } from "../store/mcp-config.js";
import type { MemoryEntry, MemoryEntryPatch } from "../store/memory-port.js";
import type { SessionChangePayload } from "../store/session-port.js";
import type { ProjectMessageSearchHit } from "../services/sessions/search.js";

export type AgentChangeAction = "created" | "updated" | "deleted";

export interface AgentChangePayload {
  agentId: string;
  action: AgentChangeAction;
}

export type AgentChangeListener = (payload: AgentChangePayload) => void;
export type SessionChangeListener = (payload: SessionChangePayload) => void;

type AgentEvent = "agent/created" | "agent/updated" | "agent/delete-completed";

export function memoryServiceOf(host: Context): MemoryService {
  const memory = host.get("memory");
  if (!memory) throw new Error("memory capability is not registered");
  return memory;
}

export class ProjectManager {
  private readonly handle: OpenProjectHandle;
  private readonly agentListeners = new Map<AgentChangeListener, () => void>();
  private readonly sessionListeners = new Map<SessionChangeListener, () => void>();

  constructor(handle: OpenProjectHandle) {
    this.handle = handle;
  }

  private register(event: AgentEvent | "session/updated", subscribe: (ctx: Context) => () => void): () => void {
    if (this.handle.fiber.state !== FIBER_STATE_CODE.ACTIVE) {
      this.handle.ctx.logger.warn("project is shut down; %s listener ignored", event);
      return () => {};
    }
    return subscribe(this.handle.ctx);
  }

  close(): void {
    for (const dispose of this.agentListeners.values()) dispose();
    for (const dispose of this.sessionListeners.values()) dispose();
    this.agentListeners.clear();
    this.sessionListeners.clear();
  }

  getRootPath(): string {
    return this.handle.project.rootPath;
  }

  getFsPort(): FsPort {
    return this.handle.project.fsPort;
  }

  getProjectId(): string {
    return this.handle.project.projectId;
  }

  regenerateProjectId(newId: string): Promise<void> {
    return this.handle.project.regenerateProjectId(newId);
  }

  listAgents(): AgentProfile[] {
    return this.handle.agents.list();
  }

  getAgentProfile(agentId: string): AgentProfile | null {
    return this.handle.agents.getProfile(agentId);
  }

  createAgent(slugBase: string | undefined, content: string, themeContent?: string): Promise<AgentProfile> {
    return this.handle.agents.create(slugBase, content, themeContent);
  }

  updateAgent(agentId: string, content: string, themeContent?: string): Promise<AgentProfile> {
    return this.handle.agents.update(agentId, content, themeContent);
  }

  onAgentChange(listener: AgentChangeListener): void {
    this.offAgentChange(listener);
    const agentChange = (action: AgentChangeAction) => (profile: AgentProfile): void =>
      listener({ agentId: profile.id, action });
    const disposers: Array<() => void> = [
      this.register("agent/created", (ctx) => ctx.on("agent/created", agentChange("created"))),
      this.register("agent/updated", (ctx) => ctx.on("agent/updated", agentChange("updated"))),
      this.register("agent/delete-completed", (ctx) =>
        ctx.on("agent/delete-completed", (agentId: string) => listener({ agentId, action: "deleted" })),
      ),
    ];
    this.agentListeners.set(listener, () => {
      for (const dispose of disposers) dispose();
    });
  }

  offAgentChange(listener: AgentChangeListener): void {
    const dispose = this.agentListeners.get(listener);
    if (!dispose) return;
    this.agentListeners.delete(listener);
    dispose();
  }

  onSessionChange(listener: SessionChangeListener): void {
    this.offSessionChange(listener);
    const dispose = this.register("session/updated", (ctx) =>
      ctx.on("session/updated", (change: SessionChangePayload) => listener(change)),
    );
    this.sessionListeners.set(listener, dispose);
  }

  offSessionChange(listener: SessionChangeListener): void {
    const dispose = this.sessionListeners.get(listener);
    if (!dispose) return;
    this.sessionListeners.delete(listener);
    dispose();
  }

  async deleteAgent(agentId: string): Promise<void> {
    await this.handle.deleteAgent(agentId);
  }

  getRawContent(agentId: string): Promise<string | null> {
    return this.handle.agents.getRawContent(agentId);
  }

  getAgentTheme(agentId: string): Promise<string> {
    return this.handle.agents.getTheme(agentId);
  }

  saveAgentTheme(agentId: string, content: string): Promise<void> {
    return this.handle.agents.saveTheme(agentId, content);
  }

  getAgentMcp(agentId: string): Promise<AgentMcpConfig> {
    return this.handle.agents.getMcp(agentId);
  }

  updateAgentMcp(
    agentId: string,
    config: { servers: ReadonlyArray<Record<string, unknown>> },
  ): Promise<AgentMcpConfig> {
    return this.handle.agents.updateMcp(agentId, config);
  }

  async getAgentMemory(agentId: string): Promise<AgentMemoryView> {
    return memoryServiceOf(this.handle.ctx).get(agentId);
  }

  async updateAgentMemory(
    agentId: string,
    input: { enabled?: boolean; core?: string },
  ): Promise<AgentMemoryView> {
    return memoryServiceOf(this.handle.ctx).update(agentId, input);
  }

  async listAgentMemoryEntries(agentId: string, query?: string): Promise<MemoryEntry[]> {
    return memoryServiceOf(this.handle.ctx).listEntries(agentId, query);
  }

  async updateAgentMemoryEntry(agentId: string, entryId: string, patch: MemoryEntryPatch): Promise<MemoryEntry> {
    return memoryServiceOf(this.handle.ctx).updateEntry(agentId, entryId, patch);
  }

  async deleteAgentMemoryEntry(agentId: string, entryId: string): Promise<void> {
    await memoryServiceOf(this.handle.ctx).deleteEntry(agentId, entryId);
  }

  getSession(agentId: string, sessionId: string): SessionInfo | null {
    return this.handle.sessions.getSession(agentId, sessionId);
  }

  listSessions(agentId: string): SessionInfo[] {
    return this.handle.sessions.listSessions(agentId);
  }

  listSessionsPage(
    agentId: string,
    limit: number,
    offset: number,
  ): { items: SessionInfo[]; hasMore: boolean } {
    return this.handle.sessions.listSessionsPage(agentId, limit, offset);
  }

  listProjectSessions(perPage: number): {
    sessions: SessionInfo[];
    byAgent: Record<string, { hasMore: boolean; loaded: number }>;
  } {
    return this.handle.sessions.listProjectSessions(perPage);
  }

  renameSession(agentId: string, sessionId: string, title: string): SessionInfo {
    return this.handle.sessions.renameSession(agentId, sessionId, title);
  }

  getSessionHistory(agentId: string, sessionId: string): unknown[] {
    return this.handle.sessions.getSessionHistory(agentId, sessionId);
  }

  getRecentSessionHistory(
    agentId: string,
    sessionId: string,
    limit: number,
    beforeId?: number,
  ): {
    entries: Array<{ id: number; message: unknown; source?: "triggered"; triggerName?: string }>;
    hasMore: boolean;
    oldestId: number | null;
  } {
    return this.handle.sessions.getRecentSessionHistory(agentId, sessionId, limit, beforeId);
  }

  deleteSession(agentId: string, sessionId: string): void {
    const store = this.handle.agents.get(agentId);
    if (!store) return;
    store.sessions.archiveSession(sessionId);
  }

  searchProjectMessages(query: string, limit: number): ProjectMessageSearchHit[] {
    return this.handle.sessions.searchProjectMessages(query, limit);
  }

  listSkills(): Promise<SkillDefinition[]> {
    return this.handle.project.skill.list();
  }

  getSkill(name: string): Promise<SkillDefinition | null> {
    return this.handle.project.skill.get(name);
  }

  createSkill(name: string, description: string, instructions: string): Promise<SkillDefinition> {
    return this.handle.project.skill.createSkill(name, description, instructions);
  }

  installSkill(zipPath: string, options?: { overwrite?: boolean }): Promise<SkillDefinition> {
    return this.handle.project.skill.installSkill(zipPath, options);
  }

  getAiAccessSettings(): { deniedPaths: string[] } {
    return this.handle.project.getAiAccessSettings();
  }

  updateAiAccessSettings(paths: string[]): Promise<{ deniedPaths: string[] }> {
    return this.handle.project.updateAiAccessSettings(paths);
  }

  getWelcomePageSettings(): { path: string | null } {
    return this.handle.project.getWelcomePageSettings();
  }

  updateWelcomePageSettings(path: string | null): Promise<{ path: string | null }> {
    return this.handle.project.updateWelcomePageSettings(path);
  }

  getSidePanelSettings(): { path: string | null } {
    return this.handle.project.getSidePanelSettings();
  }

  updateSidePanelSettings(path: string | null): Promise<{ path: string | null }> {
    return this.handle.project.updateSidePanelSettings(path);
  }

  readIndex(): Promise<string> {
    return this.handle.project.readIndex();
  }

  updateIndex(content: string): Promise<void> {
    return this.handle.project.updateIndex(content);
  }

  appendChangelog(entry: ChangelogEntry): Promise<void> {
    return this.handle.project.appendChangelog(entry);
  }

  writeFile(relativePath: string, content: string): Promise<void> {
    return this.handle.project.writeFile(relativePath, content);
  }

  createEntry(relativePath: string, action: "mkdir" | "touch"): Promise<void> {
    return this.handle.project.createEntry(relativePath, action);
  }

  deletePath(relativePath: string): Promise<void> {
    return this.handle.project.deletePath(relativePath);
  }

  renamePath(fromRelative: string, toRelative: string): Promise<void> {
    return this.handle.project.renamePath(fromRelative, toRelative);
  }

  copyFileWithin(fromRelative: string, toRelative: string): Promise<void> {
    return this.handle.project.copyFileWithin(fromRelative, toRelative);
  }

  writeBinaryFile(relativePath: string, data: Uint8Array): Promise<void> {
    return this.handle.project.writeBinaryFile(relativePath, data);
  }
}
