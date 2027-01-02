export const PROJECT_META_DIR = ".spherse";

export type FloatingPanelAnchor = "top-left" | "top-right" | "bottom-left" | "bottom-right";

export interface FloatingPanelDefaultSize {
  width: number;
  height: number;
}

export interface FloatingPanelDefaultPosition {
  anchor: FloatingPanelAnchor;
  offsetX?: number;
  offsetY?: number;
}

export interface FloatingPanelConfig {
  id: string;
  path: string;
  name?: string;
  hidden?: boolean;
  defaultSize?: FloatingPanelDefaultSize;
  defaultPosition?: FloatingPanelDefaultPosition;
}

export interface ProjectConfig {
  id: string;
  name: string;
  created: number;
  aiAccess?: { deniedPaths: string[] };
  welcomePage?: { path: string };
  sidePanel?: { path: string };
  floatingPanels?: FloatingPanelConfig[];
}

export interface TimePerceptionConfig {
  enabled: boolean;
  epochMs: number;
  startMs: number;
  flowRate: number;
  timeZone?: string;
}

export interface AgentMemoryConfig {
  enabled: boolean;
}

export interface AgentProfile {
  id: string;
  name: string;
  alias?: string;
  slug: string;
  createdAt?: number;
  model?: string;
  thinkingLevel?: ThinkingLevel;
  tools?: string[];
  context?: string[];
  quickLinks?: string[];
  output?: {
    path: string;
    naming: string;
    frontmatter?: Record<string, string>;
  };
  timePerception?: TimePerceptionConfig;
  memory?: AgentMemoryConfig;
  yolo?: boolean;
  systemPrompt: string;
  filePath: string;
}

export interface SkillDefinition {
  name: string;
  description: string;
  instructions: string;
  filePath: string;
  source: "builtin" | "project";
  files: string[];
  version?: string;
}

export type TriggerType = "time" | "event";

export interface TriggerEntry {
  id: string;
  name?: string;
  enabled: boolean;
  type: TriggerType;
  cron?: string;
  eventName?: string;
  mode: "new_session" | "existing_session" | "reusable_session";
  targetSessionId?: string;
  boundSessionId?: string;
  message: string;
  notify: boolean;
  notificationMessage?: string;
  createdAt: number;
  updatedAt: number;
}

export interface TriggerLogEntry {
  triggerId: string;
  triggerName?: string;
  agentName?: string;
  eventName?: string;
  sessionId: string;
  triggeredAt: number;
  completedAt?: number;
  status: "running" | "success" | "failed";
  error?: string;
}

export interface SessionInfo {
  id: string;
  agentId: string;
  title?: string;
  createdAt: number;
  updatedAt: number;
  status: "active" | "archived";
  source?: "manual" | "triggered";
}

export interface ProviderCredentials {
  apiKey?: string;
}

export interface SamplingParams {
  temperature?: number;
  topP?: number;
}

export type ThinkingLevel = "off" | "low" | "medium" | "high";

export interface ModelGroupSettings {
  defaultModel: string;
  providers: Record<string, ProviderCredentials>;
  sampling?: SamplingParams;
  thinkingLevel?: ThinkingLevel;
}

export interface ModelSettings {
  text: ModelGroupSettings;
  image: ModelGroupSettings;
  customProviders: CustomProviderDef[];
}

export interface ProviderCatalogItem {
  id: string;
  name: string;
  auth: {
    type: "apiKey" | "external" | "cloud" | "unknown";
    envKeys: string[];
  };
  models: ProviderModelItem[];
  custom?: boolean;
  keyless?: boolean;
  baseUrl?: string;
}

export type CloudAuthStatus = "unknown" | "signed-in" | "signed-out";

export interface CloudProviderConfig {
  baseUrl: string;
  getToken: () => Promise<string | null>;
  onTokenInvalidated?: () => void;
  initialAuthStatus?: CloudAuthStatus;
}

export interface ProviderModelItem {
  id: string;
  name: string;
  provider: string;
  api: string;
  reasoning: boolean;
  input: readonly string[];
  contextWindow?: number;
  maxTokens?: number;
}

export type ProviderCatalog = Record<string, ProviderCatalogItem>;

export interface CustomProviderDef {
  id: string;
  name: string;
  baseUrl: string;
  models: string[];
  keyless: boolean;
  supportsImageInput?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  headers?: Record<string, string>;
}
