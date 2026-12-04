import type { Context } from "../cordis.js";
import type { OpenProjectHandle } from "../host/open-project.js";
import type { DataService } from "../plugins/data/data-service.js";
import type { AgentMemoryView } from "../plugins/memory/memory-service.js";
import type { TriggerService } from "../plugins/trigger/trigger-service.js";
import type { SessionsService } from "../services/sessions/sessions-service.js";
import { ProjectManager, memoryServiceOf } from "./project-manager.js";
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
  getAgentMemory(agentId: string): Promise<AgentMemoryView>;
  updateAgentMemory(
    agentId: string,
    input: { enabled?: boolean; core?: string },
  ): Promise<AgentMemoryView>;
  listAgentMemoryEntries(agentId: string, query?: string): Promise<MemoryEntry[]>;
  updateAgentMemoryEntry(agentId: string, entryId: string, patch: MemoryEntryPatch): Promise<MemoryEntry>;
  deleteAgentMemoryEntry(agentId: string, entryId: string): Promise<void>;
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
      handle.sessions.delete(agentId, sessionId);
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
    async getAgentMemory(agentId) {
      return memoryServiceOf(host).get(agentId);
    },
    async updateAgentMemory(agentId, input) {
      return memoryServiceOf(host).update(agentId, input);
    },
    async listAgentMemoryEntries(agentId, query) {
      return memoryServiceOf(host).listEntries(agentId, query);
    },
    async updateAgentMemoryEntry(agentId, entryId, patch) {
      return memoryServiceOf(host).updateEntry(agentId, entryId, patch);
    },
    async deleteAgentMemoryEntry(agentId, entryId) {
      await memoryServiceOf(host).deleteEntry(agentId, entryId);
    },
    async shutdown() {
      if (shutdownDone) return;
      shutdownDone = true;
      projectManager.close();
      await handle.fiber.dispose();
    },
  };
}
