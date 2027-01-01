import type { ReactNode } from "react";
import type {
  CloudAuthProvider,
  CloudAuthUser,
  CloudCreditsBalanceResponse,
  DesktopPrefs,
  EnableMobileAccessOptions,
  GeneralPrefs,
  MobileAccessEvent,
  MobileAccessState,
  MobileTunnelMode,
  RestoredProject,
  SaveDialogFilter,
  SaveDialogOptions,
  ThemeMode,
  TunnelStatus,
  UpdateEvent,
  UpdateState,
  UpdateStatus,
} from "@spherse/contracts";
import type { ProjectExportMode } from "@spherse/core";

export type {
  CloudAuthProvider,
  CloudAuthUser,
  CloudCreditsBalanceResponse,
  DesktopPrefs,
  EnableMobileAccessOptions,
  GeneralPrefs,
  MobileAccessEvent,
  MobileAccessState,
  MobileTunnelMode,
  ProjectExportMode,
  RestoredProject,
  SaveDialogFilter,
  SaveDialogOptions,
  ThemeMode,
  TunnelStatus,
  UpdateEvent,
  UpdateState,
  UpdateStatus,
};

export type Surface = "desktop" | "web" | "browser";

export type ReleaseChannel = "local" | "dev" | "prod";

export interface StartupPolicy {
  readonly redirectMissingProjectToIndex?: boolean;
  readonly restoreFailureNotice?: "connect-failed" | "unexpected" | "runtime-recovery";
}

export interface HostPrefsApi {
  getPrefs(): Promise<GeneralPrefs>;
  savePrefs(prefs: GeneralPrefs): Promise<boolean>;
}

export interface DesktopPrefsApi {
  getPrefs(): Promise<DesktopPrefs>;
  savePrefs(prefs: DesktopPrefs): Promise<boolean>;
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

export interface ProjectSessionHostApi {
  restoreProjects(): Promise<RestoredProject[]>;
  setLastActiveProject(projectId: string): Promise<void>;
  getLastActiveProject(): Promise<string | null>;
  clearLastActiveProject?(): Promise<void>;
}

export interface DesktopProjectHostApi {
  selectDirectory(): Promise<string | null>;
  selectSkillZip(): Promise<string | null>;
  openProject(projectRoot: string): Promise<{ projectId: string; name?: string } | null>;
  addOpenProject(projectId: string, projectRoot: string, name?: string): Promise<void>;
  closeProject(projectId: string, projectPath: string): Promise<void>;
  openProjectFolder(projectRoot: string): Promise<void>;
  openFileExternal(absolutePath: string): Promise<void>;
  downloadFile(absolutePath: string, suggestedFilename?: string): Promise<void>;
}

export interface BrowserProjectHostApi {
  createProject(name: string): Promise<{ projectId: string }>;
  createQuickStartProject(options: { name: string; locale: string }): Promise<{ projectId: string }>;
  importProjectZip(file: File): Promise<{ projectId: string }>;
  exportProjectZip(projectId: string, mode?: ProjectExportMode): Promise<{ filename: string }>;
  deleteProject(projectId: string): Promise<{ cleanupDeferred?: boolean }>;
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
  | { status: "error"; code: "network" | "server" | "invalid_response" };

export type CloudAuthCallbackNotice =
  | { kind: "signed-in" }
  | { kind: "error"; code: "cancelled" | "session_expired" | "oauth_failed" };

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
  readonly project: ProjectSessionHostApi;
  readonly desktopProject?: DesktopProjectHostApi;
  readonly browserProject?: BrowserProjectHostApi;
  readonly updater?: UpdaterHostApi;
  readonly devTools?: DevToolsHostApi;
  readonly mobile?: MobileAccessHostApi;
  readonly auth?: AuthHostApi;
  readonly previewSandbox?: PreviewSandboxHostApi;
  readonly renderConnectPage?: () => ReactNode;
}
