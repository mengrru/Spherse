export type {
  AgentProfileContract as AgentProfile,
  AgentSummaryContract as AgentSummary,
  SessionInfoContract as SessionInfo,
  ProjectSessionListResponse,
  FileEntryContract as FileEntry,
  ContentResponseContract as ContentResponse,
  StatResponseContract as StatResponse,
  TriggerEntryContract as TriggerEntry,
  TriggerInfoEntryContract as TriggerInfo,
  TriggerLogEntryContract as TriggerLogEntry,
  ProjectTriggerListResponse,
  TriggerServerEvent,
  SkillDefinitionContract as SkillDefinition,
  SkillSummaryContract as SkillSummary,
  AgentUpdateResponse,
  AgentCreateResponse,
  BasicInfoSettingsResponse,
  AiAccessSettingsResponse,
  WelcomePageSettingsResponse,
  SidePanelSettingsResponse,
  FloatingPanelAnchorContract as FloatingPanelAnchor,
  FloatingPanelDefaultSizeContract as FloatingPanelDefaultSize,
  FloatingPanelDefaultPositionContract as FloatingPanelDefaultPosition,
  FloatingPanelConfigContract as FloatingPanelConfig,
  FloatingPanelsSettingsResponse,
  FloatingPanelMutationResponse,
  FloatingPanelRemoveResponse,
  ThemeSettingsResponse,
  McpServerConfigContract as McpServerConfig,
  AgentMcpResponse as AgentMcpConfig,
  AgentMemoryEntryContract as AgentMemoryEntry,
  AgentMemoryResponse as AgentMemoryConfig,
} from "@spherse/contracts";

export type { McpTransportType } from "@spherse/core";

export type {
  AgentMessage,
  Message,
  UserMessage,
  AssistantMessage,
  ToolResultMessage,
  TextContent,
  ImageContent,
  ThinkingContent,
  ToolCall,
} from "@spherse/core";

export interface ActiveSessionInfo {
  sessionId: string;
  agentName: string;
  sessionTitle?: string;
  floating?: boolean;
}
