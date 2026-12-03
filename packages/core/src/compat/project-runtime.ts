import type { Context } from "../cordis.js";
import type { OpenProjectHandle } from "../host/open-project.js";
import type { DataService } from "../plugins/data/data-service.js";
import type { TriggerService } from "../plugins/trigger/trigger-service.js";
import type { SessionsService } from "../services/sessions/sessions-service.js";
import { ProjectManager } from "./project-manager.js";
import type { AgentProfile } from "../types.js";
import type { AgentMcpConfig } from "../store/mcp-config.js";
import type { MemoryEntry, MemoryEntryPatch } from "../store/memory-port.js";

export interface ProjectRuntime {
  readonly projectManager: ProjectManager;
  readonly sessionRuntime: SessionsService;
  readonly triggerManager: TriggerService;
  readonly projectId: string;
  readonly dataStore: DataService | undefined;
  readonly host: Context;
  readonly timerService: { stop(): void };
  readonly pluginLoadReport: OpenProjectHandle["pluginLoadReport"];
  deleteSession(agentId: string, sessionId: string): void;
  deleteAgent(agentId: string): Promise<void>;
  updateAgent(agentId: string, content: string, themeContent?: string): Promise<AgentProfile>;
  updateAgentMcp(
    agentId: string,
    config: { servers: ReadonlyArray<Record<string, unknown>> },
  ): Promise<AgentMcpConfig>;
  getAgentMemory(agentId: string): Promise<{ enabled: boolean; core: string; coreLimit: number }>;
  updateAgentMemory(
    agentId: string,
    input: { enabled?: boolean; core?: string },
  ): Promise<{ enabled: boolean; core: string; coreLimit: number }>;
  listAgentMemoryEntries(agentId: string, query?: string): MemoryEntry[];
  updateAgentMemoryEntry(agentId: string, entryId: string, patch: MemoryEntryPatch): MemoryEntry;
  deleteAgentMemoryEntry(agentId: string, entryId: string): void;
  shutdown(): Promise<void>;
}

export function createProjectRuntime(handle: OpenProjectHandle): ProjectRuntime {
  const projectManager = new ProjectManager(handle);
  const host: Context = handle.ctx;
  let shutdownDone = false;
  return {
    projectManager,
    host,
    get sessionRuntime() {
      return handle.sessions;
    },
    get triggerManager(): TriggerService {
      const triggers = host.get("triggers");
      if (!triggers) throw new Error("trigger capability is not registered");
      return triggers;
    },
    get projectId(): string {
      return handle.project.projectId;
    },
    get dataStore(): DataService | undefined {
      return host.get("data");
    },
    timerService: { stop: () => {} },
    get pluginLoadReport() {
      return handle.pluginLoadReport;
    },
    deleteSession(agentId, sessionId) {
      const store = handle.agents.get(agentId);
      if (!store) return;
      handle.sessions.destroySession(sessionId).catch((err: unknown) => {
        host.logger.error(err);
      });
      store.sessions.archiveSession(sessionId);
    },
    deleteAgent(agentId) {
      return handle.deleteAgent(agentId);
    },
    updateAgent(agentId, content, themeContent) {
      return handle.agents.update(agentId, content, themeContent);
    },
    updateAgentMcp(agentId, config) {
      return handle.agents.updateMcp(agentId, config);
    },
    getAgentMemory(agentId) {
      return handle.agents.getMemory(agentId);
    },
    updateAgentMemory(agentId, input) {
      return handle.agents.updateMemory(agentId, input);
    },
    listAgentMemoryEntries(agentId, query) {
      return handle.agents.listMemoryEntries(agentId, query);
    },
    updateAgentMemoryEntry(agentId, entryId, patch) {
      return handle.agents.updateMemoryEntry(agentId, entryId, patch);
    },
    deleteAgentMemoryEntry(agentId, entryId) {
      handle.agents.deleteMemoryEntry(agentId, entryId);
    },
    async shutdown() {
      if (shutdownDone) return;
      shutdownDone = true;
      projectManager.close();
      await handle.fiber.dispose();
    },
  };
}
