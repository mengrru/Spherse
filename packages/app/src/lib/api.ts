import type {
  AgentProfile,
  AgentSummary,
  SessionInfo,
  ContentResponse,
  FileEntry,
  StatResponse,
  TriggerEntry,
  ProjectTriggerListResponse,
  TriggerLogEntry,
  SkillDefinition,
  SkillSummary,
  AgentCreateResponse,
  AgentUpdateResponse,
  AiAccessSettingsResponse,
  WelcomePageSettingsResponse,
  SidePanelSettingsResponse,
  FloatingPanelsSettingsResponse,
  FloatingPanelDefaultPosition,
  FloatingPanelDefaultSize,
  FloatingPanelMutationResponse,
  FloatingPanelRemoveResponse,
  ThemeSettingsResponse,
  AgentMcpConfig,
  McpServerConfig,
  AgentMemoryConfig,
  AgentMemoryEntry,
  ProjectSessionListResponse,
} from "./types";
import type {
  ProviderCatalogContract,
  TurnContextSnapshotContract,
  SessionEventLogContract,
  SessionMessagesResponse,
  SessionMessagesPageResponse,
  SessionListPageResponse,
  SessionStatusResponse,
  SessionSearchResponse,
  DataReadResponseContract as DataReadResponse,
  DataQueryResponseContract as DataQueryResponse,
  MarketplaceManifestResponse,
  MarketplaceProjectManifestResponse,
  MarketplacePromptManifestResponse,
  ProjectMarketplaceInstallRequest,
  ProjectMarketplaceInstallResponse,
  UploadResponse,
  AttachmentUploadResponse,
  ModelSettingsRequest,
  ModelSettingsResponse,
  ConnectionInfoResponse,
  ConnectionCapabilitiesResponse,
  TriggerCreateRequest,
  TriggerUpdateRequest,
} from "@spherse/contracts";
export type { AttachmentUploadResponse };

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly rpcCode?: number,
  ) {
    super(message);
  }
}

export function createAuthedFetch(accessToken?: string | null) {
  const authHeaders: Record<string, string> | undefined = accessToken
    ? { Authorization: `Bearer ${accessToken}` }
    : undefined;
  return function authedFetch(url: string, init: RequestInit = {}): Promise<Response> {
    if (!authHeaders) return fetch(url, init);
    const userHeaders = init.headers as Record<string, string> | undefined;
    return fetch(url, {
      ...init,
      headers: userHeaders ? { ...authHeaders, ...userHeaders } : authHeaders,
    });
  };
}

export interface ApiClient {
  baseUrl: string;
  accessToken: string | null;

  listAgents(): Promise<AgentSummary[]>;
  getAgent(id: string): Promise<AgentProfile>;
  createSession(agentId: string, title?: string): Promise<{ sessionId: string }>;
  sendMessage(agentId: string, id: string, content: string): Promise<{ ok: boolean }>;
  getSession(agentId: string, id: string): Promise<SessionInfo>;
  listSessions(agentId: string): Promise<SessionInfo[]>;
  listSessionsPage(agentId: string, opts?: { limit?: number; offset?: number }): Promise<SessionListPageResponse>;
  listProjectSessions(opts?: { perPage?: number }): Promise<ProjectSessionListResponse>;
  searchSessions(q: string, opts?: { limit?: number }): Promise<SessionSearchResponse>;
  getSessionMessages(agentId: string, id: string): Promise<SessionMessagesResponse>;
  getSessionMessagesPage(
    agentId: string,
    id: string,
    opts?: { limit?: number; before?: number },
  ): Promise<SessionMessagesPageResponse>;

  listContent(dirPath?: string): Promise<FileEntry[]>;
  stat(filePath: string): Promise<StatResponse>;
  getContent(filePath: string): Promise<ContentResponse | null>;
  readContent(filePath: string): Promise<ContentResponse>;
  saveContent(filePath: string, content: string): Promise<{ ok: boolean }>;
  deleteContent(filePath: string): Promise<{ ok: boolean }>;
  mkdir(dirPath: string): Promise<{ ok: boolean }>;
  touchFile(filePath: string): Promise<{ ok: boolean }>;
  renameContent(fromPath: string, toPath: string): Promise<{ ok: boolean }>;
  getFileTree(): Promise<string[]>;

  dataRead(params: {
    file: string;
    key?: string;
    path?: string;
    offset?: number;
    limit?: number;
    ifVersion?: string;
  }): Promise<DataReadResponse>;
  dataQuery(params: {
    file: string;
    name: string;
    params?: Record<string, unknown>;
    limit?: number;
    after?: string;
  }): Promise<DataQueryResponse>;
  dataMutate(params: {
    file: string;
    name: string;
    args?: Record<string, unknown>;
    idempotencyKey?: string;
  }): Promise<{ version: string; result: unknown }>;
  dataRawSet(params: { file: string; key: string; value: unknown; ifVersion?: string }): Promise<{ version: string }>;
  dataRawDelete(params: { file: string; key: string; ifVersion?: string }): Promise<{ version: string }>;

  createAgent(slugBase: string, content: string, themeContent?: string): Promise<AgentCreateResponse>;
  getAgentRaw(id: string): Promise<string>;
  getAgentTheme(id: string): Promise<string>;
  updateAgent(id: string, content: string, themeContent?: string): Promise<AgentUpdateResponse>;
  deleteAgent(id: string): Promise<{ ok: boolean }>;
  getAgentMcp(id: string): Promise<AgentMcpConfig>;
  updateAgentMcp(id: string, config: { servers: McpServerConfig[] }): Promise<AgentMcpConfig>;
  getAgentMemory(id: string): Promise<AgentMemoryConfig>;
  updateAgentMemory(id: string, config: { enabled?: boolean; core?: string }): Promise<AgentMemoryConfig>;
  listAgentMemoryEntries(id: string, query?: string): Promise<AgentMemoryEntry[]>;
  updateAgentMemoryEntry(
    id: string,
    entryId: string,
    patch: { content?: string; tags?: string[] },
  ): Promise<AgentMemoryEntry>;
  deleteAgentMemoryEntry(id: string, entryId: string): Promise<{ ok: boolean }>;

  createSkill(name: string, description: string, instructions: string): Promise<SkillDefinition>;
  installSkill(zipPath: string): Promise<SkillDefinition>;
  listSkills(): Promise<SkillSummary[]>;
  listMarketplaceSkills(): Promise<MarketplaceManifestResponse>;
  installMarketplaceSkill(name: string, version: string): Promise<SkillDefinition>;

  renameSession(agentId: string, id: string, title: string): Promise<SessionInfo>;
  deleteSession(agentId: string, id: string): Promise<{ ok: boolean }>;
  getSessionStatus(agentId: string, id: string): Promise<SessionStatusResponse>;

  getTurnContext(sessionId: string): Promise<TurnContextSnapshotContract>;
  getSessionEvents(agentId: string, sessionId: string): Promise<SessionEventLogContract>;

  getPreviewUrl(filePath: string, version?: number): string;
  downloadFile(filePath: string): Promise<Blob>;
  exportImage(srcRel: string, destAbs: string): Promise<{ ok: boolean }>;
  uploadAttachedImage(blob: Blob, meta?: { width?: number; height?: number }): Promise<AttachmentUploadResponse>;
  deleteAttachment(path: string): Promise<void>;
  uploadFile(dirPath: string, file: File): Promise<UploadResponse>;

  getAiAccessSettings(): Promise<AiAccessSettingsResponse>;
  updateAiAccessSettings(deniedPaths: string[]): Promise<AiAccessSettingsResponse>;
  getWelcomePageSettings(): Promise<WelcomePageSettingsResponse>;
  updateWelcomePageSettings(path: string | null): Promise<WelcomePageSettingsResponse>;
  getSidePanelSettings(): Promise<SidePanelSettingsResponse>;
  updateSidePanelSettings(path: string | null): Promise<SidePanelSettingsResponse>;
  getFloatingPanelSettings(): Promise<FloatingPanelsSettingsResponse>;
  addFloatingPanel(input: {
    path: string;
    name?: string;
    hidden?: boolean;
    defaultSize?: FloatingPanelDefaultSize;
    defaultPosition?: FloatingPanelDefaultPosition;
  }): Promise<FloatingPanelMutationResponse>;
  updateFloatingPanel(
    id: string,
    patch: {
      path?: string;
      name?: string | null;
      hidden?: boolean;
      defaultSize?: FloatingPanelDefaultSize | null;
      defaultPosition?: FloatingPanelDefaultPosition | null;
    },
  ): Promise<FloatingPanelMutationResponse>;
  removeFloatingPanel(id: string): Promise<FloatingPanelRemoveResponse>;
  getThemeSettings(): Promise<ThemeSettingsResponse>;
  updateThemeSettings(content: string): Promise<{ ok: boolean }>;

  listProjectTriggers(): Promise<ProjectTriggerListResponse>;
  createTrigger(agentId: string, data: TriggerCreateRequest): Promise<TriggerEntry>;
  updateTrigger(agentId: string, triggerId: string, data: TriggerUpdateRequest): Promise<TriggerEntry>;
  deleteTrigger(agentId: string, triggerId: string): Promise<{ ok: boolean }>;
  runTrigger(agentId: string, triggerId: string): Promise<{ ok: boolean }>;
  resetTriggerBinding(agentId: string, triggerId: string): Promise<TriggerEntry>;
  getTriggerLogs(agentId: string, limit?: number): Promise<TriggerLogEntry[]>;
}

export interface GlobalApiClient {
  listMarketplaceProjects(): Promise<MarketplaceProjectManifestResponse>;
  installMarketplaceProject(req: ProjectMarketplaceInstallRequest): Promise<ProjectMarketplaceInstallResponse>;
  getSupportedProviders(): Promise<ProviderCatalogContract>;
  getImageProviders(): Promise<ProviderCatalogContract>;
  getModelSettings(): Promise<ModelSettingsResponse>;
  getConnectionInfo(): Promise<ConnectionInfoResponse>;
  getConnectionCapabilities(): Promise<ConnectionCapabilitiesResponse>;
  updateModelSettings(req: ModelSettingsRequest): Promise<ModelSettingsResponse>;
  listMarketplacePrompts(language: string): Promise<MarketplacePromptManifestResponse>;
}

export function buildWsUrl(baseUrl: string, path: string, accessToken?: string | null): string {
  const wsBase = baseUrl.replace(/^http/, "ws");
  const url = `${wsBase}${path}`;
  if (!accessToken) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}token=${encodeURIComponent(accessToken)}`;
}
