import * as common from "./common.js";
import * as messages from "./messages.js";
import * as agents from "./agents.js";
import * as sessions from "./sessions.js";
import * as content from "./content.js";
import * as data from "./data.js";
import * as fileTree from "./file-tree.js";
import * as upload from "./upload.js";
import * as attachments from "./attachments.js";
import * as settings from "./settings.js";
import * as schedules from "./trigger.js";
import * as skills from "./skills.js";
import * as marketplace from "./marketplace.js";
import * as projectMarketplace from "./project-marketplace.js";
import * as promptMarketplace from "./prompt-marketplace.js";
import * as debug from "./debug.js";
import * as bus from "./bus.js";
import * as websocket from "./websocket.js";
import * as rpc from "./rpc.js";
import * as connection from "./connection.js";
import * as cloudAuth from "./cloud-auth.js";
import * as cloudSync from "./cloud-sync.js";
import * as preview from "./preview.js";

export const schemas = {
  ...common.schemas,
  ...messages.schemas,
  ...agents.schemas,
  ...sessions.schemas,
  ...content.schemas,
  ...data.schemas,
  ...fileTree.schemas,
  ...upload.schemas,
  ...attachments.schemas,
  ...settings.schemas,
  ...schedules.schemas,
  ...skills.schemas,
  ...marketplace.schemas,
  ...projectMarketplace.schemas,
  ...promptMarketplace.schemas,
  ...debug.schemas,
  ...bus.schemas,
  ...websocket.schemas,
  ...rpc.schemas,
  ...connection.schemas,
  ...cloudAuth.schemas,
  ...cloudSync.schemas,
  ...preview.schemas,
} as const;

export { parseContract, parseApiResponse } from "./common.js";
export type { OkResponse, ErrorResponse } from "./common.js";

export type {
  TextContentContract,
  ImageContentContract,
  ThinkingContentContract,
  ToolCallContentContract,
  UserOrToolContentBlockContract,
  AssistantContentBlockContract,
  UserMessageContract,
  AssistantMessageContract,
  ToolResultMessageContract,
  SystemMessageContract,
  LegacyAgentMessageContract,
  AgentMessageContract,
} from "./messages.js";

export type {
  AgentProfileContract,
  AgentSummaryContract,
  AgentListResponse,
  AgentRawResponse,
  AgentCreateResponse,
  AgentUpdateResponse,
  McpServerConfigContract,
  AgentMcpResponse,
  AgentMemoryEntryContract,
  AgentMemoryResponse,
  AgentMemoryEntriesResponse,
} from "./agents.js";

export type {
  SessionInfoContract,
  SessionListResponse,
  SessionListPageResponse,
  ProjectSessionListResponse,
  SessionCreateResponse,
  SessionMessagesResponse,
  SessionMessagesPageResponse,
  SessionStatusResponse,
  SessionSearchHit,
  SessionSearchResponse,
} from "./sessions.js";

export { CONTENT_ERROR_CODES } from "./content.js";
export type {
  FileEntryContract,
  FileEntriesResponse,
  ContentResponseContract,
  StatResponseContract,
} from "./content.js";

export type { DataReadResponseContract, DataQueryResponseContract } from "./data.js";

export type { FileTreeResponse } from "./file-tree.js";
export { UPLOAD_ERROR_CODES } from "./upload.js";
export type { UploadResponse } from "./upload.js";
export {
  MAX_ATTACHMENT_BYTES,
  MAX_FILE_ATTACHMENT_BYTES,
  MAX_BROWSER_FILE_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
} from "./attachments.js";
export type {
  ChatAttachmentContract,
  AttachmentUploadResponse,
} from "./attachments.js";
export { MAX_PROJECT_ZIP_BYTES, PROJECT_ZIP_ERROR_CODES } from "./project-zip.js";
export type { ProjectZipErrorCode } from "./project-zip.js";

export {
  MAX_PROJECT_NAME_LENGTH,
  MAX_FLOATING_PANELS,
  MIN_FLOATING_PANEL_WIDTH,
  MIN_FLOATING_PANEL_HEIGHT,
  MAX_FLOATING_PANEL_DEFAULT_WIDTH,
  MAX_FLOATING_PANEL_DEFAULT_HEIGHT,
  MAX_FLOATING_PANEL_OFFSET,
} from "./settings.js";
export type {
  ProviderCatalogItemContract,
  ProviderCatalogContract,
  BasicInfoSettingsRequest,
  BasicInfoSettingsResponse,
  AiAccessSettingsRequest,
  AiAccessSettingsResponse,
  WelcomePageSettingsRequest,
  WelcomePageSettingsResponse,
  SidePanelSettingsRequest,
  SidePanelSettingsResponse,
  FloatingPanelAnchorContract,
  FloatingPanelDefaultSizeContract,
  FloatingPanelDefaultPositionContract,
  FloatingPanelConfigContract,
  FloatingPanelsSettingsResponse,
  FloatingPanelAddRequest,
  FloatingPanelUpdateRequest,
  FloatingPanelRemoveRequest,
  FloatingPanelMutationResponse,
  FloatingPanelRemoveResponse,
  ThemeSettingsRequest,
  ThemeSettingsResponse,
  CustomProviderDefContract,
  ModelSettingsRequest,
  ModelSettingsResponse,
} from "./settings.js";

export type {
  TriggerEntryContract,
  TriggerInfoEntryContract,
  TriggerListResponse,
  ProjectTriggerListResponse,
  TriggerCreateRequest,
  TriggerUpdateRequest,
  TriggerLogEntryContract,
  TriggerLogListResponse,
} from "./trigger.js";

export type { SkillDefinitionContract, SkillSummaryContract, SkillListResponse } from "./skills.js";
export type {
  MarketplaceSkillEntry,
  MarketplaceManifestResponse,
} from "./marketplace.js";
export type {
  MarketplaceProjectEntry,
  MarketplaceProjectManifestResponse,
  ProjectMarketplaceInstallRequest,
  ProjectMarketplaceInstallResponse,
} from "./project-marketplace.js";
export type {
  MarketplacePromptEntry,
  MarketplacePromptManifestResponse,
} from "./prompt-marketplace.js";
export type {
  TurnContextSnapshotContract,
  DebugSessionEventContract,
  SessionEventLogContract,
} from "./debug.js";
export type {
  ProjectListEntry,
  ProjectListResponse,
  ProjectInfoResponse,
  ConnectionInfoResponse,
  ProjectMethodCapabilities,
  ConnectionCapabilitiesResponse,
} from "./connection.js";

export {
  parseChatServerEvent,
  parseChatSessionEvent,
  ErrorEventCode,
} from "./websocket.js";
export type { ChatServerEvent, ChatSessionEvent } from "./websocket.js";
export {
  RPC_PROTOCOL_VERSION,
  RpcErrorCode,
  parseRpcClientFrame,
  parseRpcServerFrame,
  isRpcPongFrame,
  chatScope,
  parseChatScope,
  busScope,
  parseBusScope,
  BUS_CHANNELS,
  GLOBAL_BUS_PROJECT_ID,
} from "./rpc.js";
export type {
  RpcErrorObject,
  RpcClientFrame,
  RpcServerFrame,
  RpcCallFrame,
  RpcSubFrame,
  RpcUnsubFrame,
  RpcPingFrame,
  RpcCloseFrame,
  RpcResultFrame,
  RpcEventFrame,
  RpcSnapshotFrame,
  RpcPongFrame,
  BusChannelScope,
} from "./rpc.js";

export {
  parseTriggerServerEvent,
} from "./bus.js";
export type {
  TriggerServerEvent,
  AgentUpdatedEvent,
  SessionUpdatedEvent,
  FsWatchChangeEvent,
  SyncPulledEvent,
  SyncBusEvent,
} from "./bus.js";

export { rpcMethodSchemas, type RpcMethodName, type RpcMethodSchema } from "./rpc-methods.js";

export {
  parseCloudAuthMeResponse,
  parseCloudLlmTokenResponse,
  parseCloudCreditsBalanceResponse,
} from "./cloud-auth.js";
export type {
  CloudAuthProvider,
  CloudAuthUser,
  CloudAuthMeResponse,
  CloudAuthErrorResponse,
  CloudLlmTokenResponse,
  CloudCreditsBalanceResponse,
} from "./cloud-auth.js";

export {
  parseCloudListSpacesResponse,
  parseCloudCreateSpaceResponse,
  parseCloudGetSpaceResponse,
  parseCloudSpaceChangesResponse,
  parseCloudPresignUploadResponse,
  parseCloudPresignDownloadResponse,
  parseCloudCommitResponse,
  parseCloudRevisionConflictResponse,
} from "./cloud-sync.js";
export type {
  CloudSpaceRole,
  CloudSpaceSummary,
  CloudSyncQuota,
  CloudListSpacesResponse,
  CloudCreateSpaceRequest,
  CloudCreateSpaceResponse,
  CloudGetSpaceResponse,
  CloudFileEntry,
  CloudSpaceChangesResponse,
  CloudPresignUploadItem,
  CloudPresignUploadRequest,
  CloudPresignUploadEntry,
  CloudPresignUploadResponse,
  CloudPresignDownloadRequest,
  CloudPresignDownloadEntry,
  CloudPresignDownloadResponse,
  CloudCommitOp,
  CloudCommitRequest,
  CloudCommitResponse,
  CloudRevisionConflictResponse,
  SyncPhaseContract,
  SyncPendingConflictContract,
  SyncSkippedOversizedFileContract,
  SyncErrorInfoContract,
  SyncStatusSnapshotContract,
  SyncCycleResultContract,
  SyncConflictChoiceContract,
  SyncResolveConflictResponse,
  SyncListCloudSpacesResponse,
  SyncPullCloudSpaceResponse,
} from "./cloud-sync.js";

export { parsePreviewTicketResponse } from "./preview.js";
export type { PreviewTicketResponse } from "./preview.js";

export type {
  RestoredProject,
  SaveDialogFilter,
  SaveDialogOptions,
  ThemeMode,
  GeneralPrefs,
  DesktopPrefs,
  UpdateStatus,
  UpdateState,
  UpdateEvent,
  TunnelStatus,
  MobileTunnelMode,
  MobileAccessState,
  MobileAccessEvent,
  EnableMobileAccessOptions,
} from "./host.js";
