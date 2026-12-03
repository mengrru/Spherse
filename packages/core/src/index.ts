import type { SessionsService } from "./services/sessions/sessions-service.js";
import type { TriggerService } from "./plugins/trigger/trigger-service.js";

export { Context, FIBER_STATE, FIBER_STATE_CODE, Service, fiberStateName, symbols } from "./cordis.js";
export type { Component, Events, Fiber, FiberStateName, Inject } from "./cordis.js";
export {
  NotFoundError,
  ValidationError,
  AccessDeniedError,
  ConflictError,
  ModelNotConfiguredError,
  MigrationRequiredError,
} from "./errors.js";
export {
  VersionConflictError,
  ManifestStaleError,
  UnknownEntryError,
  DataValidationError,
  DataFileCorruptedError,
  ForbiddenKeyError,
} from "./plugins/data/types.js";
export { createDataStore } from "./plugins/data/data-store.js";
export { ModelCatalog, CUSTOM_PROVIDER_DEFAULTS } from "./services/models/catalog.js";
export { serverAccessPolicy } from "./services/access/access-policy.js";
export { categorizePath } from "./services/access/path-category.js";
export {
  resolveProjectPath,
  isProjectMetaPath,
  assertInsideProject,
  isPathInside,
} from "./utils/path-safety.js";
export { shouldSkipDirEntry } from "./utils/fs-walk.js";
export { isBinaryBuffer, BINARY_SAMPLE_SIZE } from "./utils/binary-detect.js";
export { settleWithin } from "./utils/settle-within.js";
export { FileWriteMutex } from "./utils/file-write-mutex.js";
export { OpfsFsPort } from "./store/opfs-fs-port.js";
export { IdbSessionStore } from "./store/idb-session-store.js";
export { IdbMemoryStore } from "./store/idb-memory-store.js";

export type {
  TimePerceptionConfig,
  ProviderCredentials,
  SamplingParams,
  ThinkingLevel,
  ModelGroupSettings,
  ModelSettings,
  ProviderCatalogItem,
  CustomProviderDef,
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
  TurnEnd,
  ToolCallView,
  ToolResultView,
  ToolVeto,
  ToolVetoNext,
} from "./services/session/events.js";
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
export type { ImageCardDetails, ImageCardResultDetails } from "./plugins/fs/tools/generate-image.js";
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

export type SessionManager = SessionsService;
export type TriggerManager = TriggerService;
export { openProject } from "./host/open-project.js";
export type {
  OpenProjectOptions,
  OpenProjectHandle,
  ProjectHandles,
  ProjectRunConfig,
  PluginLoadReport,
  PluginLoadStage,
  SkippedPlugin,
} from "./host/open-project.js";
export { ProjectManager } from "./compat/project-manager.js";
export { createProjectRuntime } from "./compat/project-runtime.js";
export type {
  AgentChangeAction,
  AgentChangePayload,
  AgentChangeListener,
  SessionChangeListener,
} from "./compat/project-manager.js";
export type { ProviderCatalog } from "./types.js";
export type { ProjectRuntime } from "./compat/project-runtime.js";
export type { PlatformStorageComponent } from "./host/platform-storage.js";
export type { McpService } from "./plugins/mcp/mcp-service.js";
export type { DataService } from "./plugins/data/data-service.js";
export type { SessionComponentConfig } from "./services/session/session-component.js";
