import type { SessionsService } from "./services/sessions/sessions-service.js";
import type { TriggerService } from "./plugins/trigger/trigger-service.js";

export type { Component, Context, Events, Fiber, FiberStateName, Inject, Service } from "./cordis.js";
export {
  NotFoundError,
  ValidationError,
  AccessDeniedError,
  ConflictError,
  ModelNotConfiguredError,
  MigrationRequiredError,
  VersionConflictError,
  ManifestStaleError,
  UnknownEntryError,
  DataValidationError,
  DataFileCorruptedError,
  ForbiddenKeyError,
  StoreClosedError,
} from "./errors.js";
export {
  ModelCatalog,
  CUSTOM_PROVIDER_DEFAULTS,
  SPHERSE_CLOUD_PROVIDER_ID,
  SPHERSE_CLOUD_DEFAULT_MODEL,
} from "./services/models/catalog.js";
export { serverAccessPolicy } from "./services/access/access-policy.js";
export { categorizePath } from "./services/access/path-category.js";
export {
  resolveProjectPath,
  assertInsideProject,
  isPathInside,
  toProjectRelativePath,
} from "./utils/path-safety.js";
export { shouldSkipDirEntry } from "./utils/fs-walk.js";
export { isBinaryBuffer, BINARY_SAMPLE_SIZE } from "./utils/binary-detect.js";
export { settleWithin } from "./utils/settle-within.js";
export {
  parseMarketplaceProjectZip,
  parseLocalProjectZip,
  extractMarketplaceProjectArchive,
  exportProjectZip,
} from "./store/project-zip.js";
export type { ProjectExportMode } from "./store/project-zip.js";
export { SKILL_ZIP_LIMITS, PROJECT_ZIP_LIMITS, sanitizeZipRootFolderName } from "./utils/zip.js";
export {
  FLOATING_PANEL_LIMITS,
  MAX_PROJECT_NAME_LENGTH,
  normalizeProjectName,
} from "./store/project-config.js";
export type { SafeZipArchive } from "./utils/zip.js";

export type {
  TimePerceptionConfig,
  ProviderCredentials,
  SamplingParams,
  ThinkingLevel,
  ModelGroupSettings,
  ModelSettings,
  ProviderCatalogItem,
  CustomProviderDef,
  CloudAuthStatus,
  CloudProviderConfig,
} from "./types.js";
export type { Logger } from "./logger.js";
export type {
  SessionScope,
  ContextBlock,
  Prioritized,
  StreamDecorator,
  ContextProjector,
  PreviewTransform,
  NamespaceToolSet,
  TurnStart,
  TurnEventAppender,
  SummarizeInput,
  SummarizeOutcome,
  TurnContextUsage,
  TurnMessageEntry,
  TurnEnd,
  CompactionMode,
  CompactionRequest,
  ToolCallView,
  ToolResultView,
  ToolVeto,
  ToolVetoNext,
} from "./services/session/events.js";
export type { ProjectUpdatedPayload } from "./services/project/events.js";
export type { AgentConfigChangeKind } from "./services/agents/events.js";
export type { SessionEvent } from "./services/sessions/events.js";
export type { SessionControlEvent } from "./services/sessions/types.js";
export type { Attachment } from "./services/session/attachments/index.js";
export type { FsPort, FsWatchEvent } from "./store/fs-port.js";
export type { SessionStorePort, SessionChangePayload } from "./store/session-port.js";
export type { MemoryStorePort, MemoryEntry, MemoryEntryPatch } from "./store/memory-port.js";
export type { ProjectStorageOptions } from "./store/storage-port.js";
export type { McpTransportType } from "./store/mcp-config.js";
export type { PathCategory } from "./services/access/path-category.js";
export type { AccessPolicy, Decision } from "./services/access/access-policy.js";
export type {
  DataStore,
  DataChangeEvent,
  OutlineResult,
  ReadResult,
  QueryResult,
  MutateResult,
  WriteResult,
} from "./plugins/data/types.js";
export type { TriggerEventPayload } from "./plugins/trigger/executor.js";
export type { RenderCardDetails, RenderCardResultDetails } from "./plugins/render/tools/render-card.js";
export type {
  ImageCardDetails,
  ImageCardResultDetails,
  ImageGenerationErrorCode,
} from "./plugins/fs/tools/generate-image.js";
export type {
  ImageSearchCardItem,
  ImageSearchCardDetails,
  ImageSearchCardResultDetails,
} from "./plugins/deepseek-tools/tools/image-search.js";
export type { ManageAgentDetails } from "./plugins/agent-mgmt/tools/manage-agent.js";
export type { ManageTriggerDetails } from "./plugins/trigger/manage-trigger.js";
export type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
export type {
  Message,
  UserMessage,
  AssistantMessage,
  ToolResultMessage,
  TextContent,
  ImageContent,
  ThinkingContent,
  ToolCall,
} from "@earendil-works/pi-ai";

export { openProject } from "./host/open-project.js";
export { createAgentHost } from "./host/create-agent-host.js";
export { createStoragePlugin } from "./host/platform-storage.js";
export { assertActive } from "./utils/assert-active.js";
export type { AgentHost } from "./host/create-agent-host.js";
export type {
  OpenProjectOptions,
  OpenProjectHandle,
  ProjectHandles,
  ProjectRunConfig,
  PluginLoadReport,
  PluginLoadStage,
  SkippedPlugin,
} from "./host/open-project.js";
export type { ProviderCatalog } from "./types.js";
export type { StoragePlugin } from "./host/platform-storage.js";
export type { McpService } from "./plugins/mcp/mcp-service.js";
export type { DataService } from "./plugins/data/data-service.js";
export type { SessionsService };
export type { TriggerService };
export type { MemoryService } from "./plugins/memory/memory-service.js";
export type { ModelsHandle } from "./services/models/models-service.js";
export type { SessionComponentConfig } from "./services/session/session-component.js";
