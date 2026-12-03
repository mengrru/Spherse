import type { AgentProfile } from "../../types.js";
import type { SessionChangePayload } from "../../store/session-port.js";
import type { ProjectService } from "../project/project-service.js";

export type AgentConfigChangeKind = "mcp" | "tools" | "profile";

declare module "cordis" {
  interface Events {
    "agent/created"(this: ProjectService, profile: AgentProfile): void;
    "agent/updated"(this: ProjectService, profile: AgentProfile): void;
    "session/updated"(this: ProjectService, change: SessionChangePayload): void;
    "agent/deleted"(this: ProjectService, agentId: string): Promise<void> | void;
    "agent/delete-completed"(this: ProjectService, agentId: string): void;
    "agent/config-changed"(this: ProjectService, agentId: string, kind: AgentConfigChangeKind): Promise<void> | void;
  }
}
