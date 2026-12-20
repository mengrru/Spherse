import type { ReactNode } from "react";
import type {
  CloudAuthProvider,
  CloudAuthUser,
  CloudCreditsBalanceResponse,
} from "@spherse/contracts";
import type { ProjectExportMode } from "@spherse/core";

export type {
  CloudAuthProvider,
  CloudAuthUser,
  CloudCreditsBalanceResponse,
  ProjectExportMode,
};

export interface RestoredProject {
  id: string;
  path: string;
  name: string;
  lastOpened: string;
}

export interface SaveDialogFilter {
  name: string;
  extensions: string[];
}

export interface SaveDialogOptions {
  defaultPath?: string;
  filters?: SaveDialogFilter[];
}

export type ThemeMode = "light" | "dark" | "system";

export type UpdateStatus =
  | "idle" | "checking" | "upToDate"
  | "available" | "downloading" | "downloaded" | "error";

export interface UpdateState {
  status: UpdateStatus;
  version?: string;
  releaseNotes?: string;
  downloadUrl?: string;
  inAppUpdate?: boolean;
  percent?: number;
  errorMessage?: string;
  errorPhase?: "check" | "download";
}

export type UpdateEvent =
  | {
      type: "update-available";
      version: string;
      releaseNotes: string;
      downloadUrl?: string;
      silent: boolean;
      inAppUpdate?: boolean;
    }
  | { type: "update-not-available" }
  | { type: "download-progress"; percent: number }
  | { type: "update-downloaded" }
  | {
      type: "update-cancelled";
      version?: string;
      releaseNotes?: string;
      downloadUrl?: string;
      inAppUpdate?: boolean;
    }
  | { type: "update-error"; message: string; phase?: "check" | "download" };

export type Surface = "desktop" | "web" | "browser";

export type ReleaseChannel = "local" | "dev" | "prod";

export type OpenProjectMode = "directory" | "create-name";

export interface StartupPolicy {
  readonly redirectMissingProjectToIndex?: boolean;
  readonly restoreFailureNotice?: "connect-failed" | "unexpected" | "runtime-recovery";
}

export interface GeneralPrefs {
  locale: string;
  tabsEnabled: boolean;
}

export interface DesktopPrefs {
  theme: ThemeMode;
  debugToolsEnabled: boolean;
  closeToTray: boolean;
}

export interface HostPrefsApi {
  getPrefs(): Promise<GeneralPrefs>;
  savePrefs(prefs: GeneralPrefs): Promise<boolean>;
}

export interface DesktopPrefsApi {
  getPrefs(): Promise<DesktopPrefs>;
  savePrefs(prefs: DesktopPrefs): Promise<boolean>;
}

export type TunnelStatus = "stopped" | "starting" | "running" | "error";

export type MobileTunnelMode = "quick" | "manual";

export interface MobileAccessState {
  enabled: boolean;
  token: string | null;
  mode: MobileTunnelMode;
  serverPort: number | null;
  manualDomain: string | null;
  tunnel: {
    status: TunnelStatus;
    publicUrl: string | null;
    startedAt: string | null;
    error: string | null;
  };
}

export type MobileAccessEvent = { type: "state"; state: MobileAccessState };

export interface EnableMobileAccessOptions {
  mode?: MobileTunnelMode;
  publicDomain?: string;
}

export interface MobileAccessHostApi {
  getMobileAccessState(): Promise<MobileAccessState>;
  enableMobileAccess(options?: EnableMobileAccessOptions): Promise<MobileAccessState>;
  disableMobileAccess(): Promise<MobileAccessState>;
  regenerateToken(): Promise<MobileAccessState>;
  restartTunnel(): Promise<MobileAccessState>;
  setMobileMode(mode: MobileTunnelMode): Promise<MobileAccessState>;
  setPublicDomain(domain: string): Promise<MobileAccessState>;
  onMobileAccessEvent(callback: (event: MobileAccessEvent) => void): () => void;
}

export interface ProjectHostApi {
  readonly openMode?: OpenProjectMode;
  selectDirectory(): Promise<string | null>;
  selectSkillZip(): Promise<string | null>;
  openProject(projectRoot: string): Promise<{ projectId: string } | null>;
  createQuickStartProject?(options: { name: string; locale: string }): Promise<{ projectId: string }>;
  importProjectZip?(file: File): Promise<{ projectId: string }>;
  exportProjectZip?(projectId: string, mode?: ProjectExportMode): Promise<{ filename: string }>;
  restoreProjects(): Promise<RestoredProject[]>;
  addOpenProject(projectId: string, projectRoot: string): Promise<void>;
  closeProject(projectId: string, projectPath: string): Promise<void>;
  openProjectFolder(projectRoot: string): Promise<void>;
  openFileExternal(absolutePath: string): Promise<void>;
  downloadFile?(absolutePath: string): Promise<void>;
  setLastActiveProject(projectId: string): Promise<void>;
  getLastActiveProject(): Promise<string | null>;
}

export interface UpdaterHostApi {
  checkForUpdates(opts: { silent: boolean }): Promise<void>;
  downloadUpdate(): Promise<void>;
  installUpdate(): Promise<void>;
  cancelUpdate(): Promise<void>;
  getUpdateState(): Promise<UpdateState>;
  getAppVersion(): Promise<string>;
  onUpdateEvent(callback: (event: UpdateEvent) => void): () => void;
}

export interface DevToolsHostApi {
  isDev(): Promise<boolean>;
  toggleDevTools(): Promise<void>;
  isDevToolsOpen(): Promise<boolean>;
  getElectronStoreData(): Promise<Record<string, unknown>>;
  reloadRenderer(): Promise<void>;
  resetAppData(): Promise<void>;
}

export type CloudAuthState =
  | { status: "loading" }
  | { status: "signed-out" }
  | { status: "signed-in"; user: CloudAuthUser }
  | { status: "error"; code: "timeout" | "network" | "server" | "invalid_response" };

export type CloudAuthCallbackNotice =
  | { kind: "signed-in" }
  | { kind: "error"; code: "cancelled" | "session_expired" | "upstream_timeout" | "oauth_failed" };

export type CloudCreditsState =
  | { status: "idle" }
  | { status: "loading"; balance?: CloudCreditsBalanceResponse }
  | { status: "loaded"; balance: CloudCreditsBalanceResponse }
  | { status: "error"; balance?: CloudCreditsBalanceResponse };

export interface AuthHostApi {
  readonly providers: readonly CloudAuthProvider[];
  getAuthState(): Promise<CloudAuthState>;
  refreshAuthState(): Promise<CloudAuthState>;
  onAuthStateChange(callback: (state: CloudAuthState) => void): () => void;
  signInWithOAuth(provider: CloudAuthProvider): void;
  cancelOAuthSignIn?(): void;
  signOut(): Promise<void>;
  consumeCallbackNotice(): CloudAuthCallbackNotice | null;
  getCreditsState?(): CloudCreditsState;
  refreshCredits?(): Promise<CloudCreditsState>;
  onCreditsStateChange?(callback: (state: CloudCreditsState) => void): () => void;
  dispose?(): void;
}

export interface SandboxCardDescriptor {
  projectId: string;
  html: string;
  baseDir: string;
}

export interface PreviewResourceResult {
  status: number;
  contentType: string;
  body: ArrayBuffer;
  headers?: Record<string, string>;
}

export interface PreviewSandboxHostApi {
  readonly sandboxOrigin: string | null;
  getActiveSandboxOrigin(): string | null;
  ensureReady(): Promise<boolean>;
  getFileFrameUrl(projectId: string, relPath: string, reloadKey?: number): string | null;
  registerCard(card: SandboxCardDescriptor): { url: string; dispose: () => void } | null;
  readPreviewResource(
    projectId: string,
    relPath: string,
    options?: { range?: string | null; ifNoneMatch?: string | null },
  ): Promise<PreviewResourceResult>;
}

export interface HostBridge {
  readonly surface: Surface;
  readonly channel?: ReleaseChannel;
  readonly startup?: StartupPolicy;
  getServerBaseUrl(): Promise<string>;
  getServerAccessToken?(): Promise<string | null>;
  clearConnection?(): Promise<void>;
  getAppVersion(): Promise<string>;
  readonly prefs: HostPrefsApi;
  readonly desktopPrefs?: DesktopPrefsApi;
  openExternal(url: string): Promise<void>;
  saveBlob?(filename: string, blob: Blob): Promise<void>;
  showSaveDialog?(options: SaveDialogOptions): Promise<string | null>;
  readonly project?: ProjectHostApi;
  readonly updater?: UpdaterHostApi;
  readonly devTools?: DevToolsHostApi;
  readonly mobile?: MobileAccessHostApi;
  readonly auth?: AuthHostApi;
  readonly previewSandbox?: PreviewSandboxHostApi;
  readonly renderConnectPage?: () => ReactNode;
}
