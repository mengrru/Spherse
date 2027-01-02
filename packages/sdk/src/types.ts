export type SdkContainer =
  | "home"
  | "side-panel"
  | "floating-panel"
  | "chat-card"
  | "content-preview"
  | "floating-content"
  | "split-pane";

export interface SdkHostCapabilities {
  floatingChat: boolean;
  floatingContent: boolean;
  splitPane: boolean;
  fileUpload: boolean;
  fileDownload: boolean;
  agentTrigger: boolean;
  clipboardWrite: boolean;
}

export interface SdkHostInfo {
  surface: "desktop" | "web" | "browser";
  viewport: "wide" | "narrow";
  locale: string;
  colorScheme: "light" | "dark";
  container: SdkContainer;
  project: {
    id: string;
    name: string;
  };
  capabilities: SdkHostCapabilities;
}

export interface SpherseRuntime {
  sessionId: string;
  agentId?: string;
  projectId?: string;
}

export type OpenFileParams = {
  path: string;
  float?: boolean;
  split?: boolean;
};

export type OpenSessionParams = {
  sessionId: string;
  float?: boolean;
};

export type CreateSessionParams = {
  agentId?: string;
  agentSlug?: string;
  message?: string;
  name?: string;
  open?: boolean;
  float?: boolean;
};

export interface CreateSessionResult {
  sessionId: string;
}

export type SendMessageParams = {
  sessionId: string;
  message: string;
  open?: boolean;
  float?: boolean;
};

export type UploadFileParams = {
  dirPath?: string;
  name?: string;
  data: Blob | File;
};

export interface UploadFileResult {
  path: string;
  bytes: number;
  renamed: boolean;
}

export type DownloadFileParams = {
  data: Blob | string;
  filename: string;
  mimeType?: string;
};

export type ConfirmParams = {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  destructive?: boolean;
};

export type ToastVariant = "default" | "success" | "error" | "warning" | "info";

export type ToastParams = {
  message: string;
  variant?: ToastVariant;
  description?: string;
};

export type EmitTriggerEventParams = {
  eventName: string;
  payload?: string;
};

export interface SpherseSdkError extends Error {
  code: string;
  currentVersion?: string;
  fields?: Record<string, string>;
  validNames?: string[];
  detail?: string;
}

export type DataFileParams = {
  file: string;
};

export type DataReadParams = {
  file: string;
  key?: string;
  path?: string;
  offset?: number;
  limit?: number;
  ifVersion?: string;
};

export interface DataReadResult {
  version: string;
  unchanged?: boolean;
  value?: unknown;
  total?: number;
  offset?: number;
  limit?: number;
  truncated?: boolean;
  note?: string;
}

export type DataGetParams = {
  file: string;
  key: string;
};

export type DataSetParams = {
  file: string;
  key: string;
  value: unknown;
  ifVersion?: string;
  withVersion?: boolean;
};

export interface DataSetVersionedResult {
  version: string;
  value: unknown;
}

export type DataDeleteParams = {
  file: string;
  key: string;
  ifVersion?: string;
  withVersion?: boolean;
};

export interface DataDeleteVersionedResult {
  version: string;
  deleted: true;
}

export type DataMutateParams = {
  file: string;
  name: string;
  args?: Record<string, unknown>;
  idempotencyKey?: string;
  ifVersion?: string;
  withVersion?: boolean;
};

export interface DataMutateVersionedResult {
  version: string;
  result: unknown;
}

export type DataQueryParams = {
  file: string;
  name: string;
  params?: Record<string, unknown>;
  limit?: number;
  after?: string;
};

export interface DataQueryResult {
  version: string;
  value: unknown;
  total: number;
  count: number;
  pagination: "cursor" | "offset-drift";
  nextAfter?: string;
  truncatedItems?: number[];
  note?: string;
}

export type FileUpdateFilter =
  | { path: string; prefix?: undefined }
  | { prefix: string; path?: undefined };

export interface FileUpdateEvent {
  path: string;
}

export type NavigateEvent =
  | { kind: "welcome" }
  | { kind: "chat"; sessionId: string }
  | { kind: "file"; path: string }
  | { kind: "browser"; url: string };

export interface SessionUpdateEvent {
  agentId: string;
  sessionId: string;
  action: "created" | "updated" | "deleted";
}

export interface AgentUpdateEvent {
  agentId: string;
  action: "created" | "updated" | "deleted";
}

export type HostChangeEvent = SdkHostInfo;

export interface SpherseEventsApi {
  on(
    event: "file:update",
    filter: FileUpdateFilter,
    handler: (payload: FileUpdateEvent) => void | Promise<void>,
  ): () => void;
  on(
    event: "navigate",
    handler: (payload: NavigateEvent) => void | Promise<void>,
  ): () => void;
  on(
    event: "host:change",
    handler: (payload: HostChangeEvent) => void | Promise<void>,
  ): () => void;
  on(
    event: "session:update",
    handler: (payload: SessionUpdateEvent) => void | Promise<void>,
  ): () => void;
  on(
    event: "agent:update",
    handler: (payload: AgentUpdateEvent) => void | Promise<void>,
  ): () => void;
}

export interface SpherseDataApi {
  read(params: DataReadParams & Record<string, unknown>): Promise<DataReadResult>;
  get(params: DataGetParams & Record<string, unknown>): Promise<unknown>;
  set(params: DataSetParams & { withVersion: true } & Record<string, unknown>): Promise<DataSetVersionedResult>;
  set(params: DataSetParams & { withVersion?: false } & Record<string, unknown>): Promise<unknown>;
  set(params: DataSetParams & Record<string, unknown>): Promise<unknown>;
  delete(params: DataDeleteParams & { withVersion: true } & Record<string, unknown>): Promise<DataDeleteVersionedResult>;
  delete(params: DataDeleteParams & { withVersion?: false } & Record<string, unknown>): Promise<unknown>;
  delete(params: DataDeleteParams & Record<string, unknown>): Promise<unknown>;
  keys(params: DataFileParams & Record<string, unknown>): Promise<unknown>;
  entries(params: DataFileParams & Record<string, unknown>): Promise<unknown>;
  mutate(params: DataMutateParams & { withVersion: true } & Record<string, unknown>): Promise<DataMutateVersionedResult>;
  mutate(params: DataMutateParams & { withVersion?: false } & Record<string, unknown>): Promise<unknown>;
  mutate(params: DataMutateParams & Record<string, unknown>): Promise<unknown>;
  query(params: DataQueryParams & Record<string, unknown>): Promise<DataQueryResult>;
}

export interface SpherseApiBridge {
  call(op: string, args?: Record<string, unknown>): Promise<unknown>;
  agents: {
    list(): Promise<unknown>;
    get(id: string): Promise<unknown>;
  };
  sessions: {
    list(agentId: string): Promise<unknown>;
    listProject(opts?: { perPage?: number }): Promise<unknown>;
    get(agentId: string, id: string): Promise<unknown>;
    messages(agentId: string, id: string): Promise<unknown>;
    messagesPage(agentId: string, id: string, opts?: { limit?: number; before?: number }): Promise<unknown>;
    status(agentId: string, id: string): Promise<unknown>;
    search(q: string, opts?: { limit?: number }): Promise<unknown>;
  };
  content: {
    get(filePath: string): Promise<unknown>;
    listDir(dirPath: string): Promise<unknown>;
    stat(filePath: string): Promise<unknown>;
  };
  fileTree(): Promise<unknown>;
}

export interface SpherseClipboardApi {
  writeText(text: string): Promise<void>;
}

export interface SpherseUiApi {
  confirm(params: ConfirmParams): Promise<boolean>;
}

export interface SpherseSdk {
  version: string;
  call<T = unknown>(action: string, params: Record<string, unknown> | null, timeoutMs?: number): Promise<T>;
  fire(action: string, params: Record<string, unknown> | null): void;
  getRuntime(): Promise<SpherseRuntime | null>;
  readonly runtime: SpherseRuntime | null;
  getHost(): Promise<SdkHostInfo>;
  readonly host: SdkHostInfo | null;
  createSession(params: CreateSessionParams & Record<string, unknown>): Promise<CreateSessionResult>;
  sendMessage(params: SendMessageParams & Record<string, unknown>): Promise<void>;
  uploadFile(params: UploadFileParams & Record<string, unknown>): Promise<UploadFileResult>;
  download(params: DownloadFileParams & Record<string, unknown>): Promise<void>;
  openFile(value: string | (OpenFileParams & Record<string, unknown>)): void;
  openExternalLink(value: string | ({ url: string } & Record<string, unknown>)): void;
  openSession(value: string | (OpenSessionParams & Record<string, unknown>)): void;
  floatSession(value: string | ({ sessionId: string } & Record<string, unknown>)): void;
  unfloatSession(): void;
  floatContent(value: string | ({ path: string } & Record<string, unknown>)): void;
  unfloatContent(value: string | ({ path: string } & Record<string, unknown>)): void;
  splitContent(value: string | ({ path: string } & Record<string, unknown>)): void;
  unsplitContent(): void;
  emitAgentTriggerEvent(params: EmitTriggerEventParams & Record<string, unknown>): void;
  toast(params: ToastParams & Record<string, unknown>): void;
  clipboard: SpherseClipboardApi;
  ui: SpherseUiApi;
  data: SpherseDataApi;
  api: SpherseApiBridge;
  events: SpherseEventsApi;
}
