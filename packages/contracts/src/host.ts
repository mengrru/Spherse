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

export interface GeneralPrefs {
  locale: string;
  tabsEnabled: boolean;
  theme?: ThemeMode;
}

export interface DesktopPrefs {
  debugToolsEnabled: boolean;
  closeToTray: boolean;
}

export type UpdateStatus =
  | "idle"
  | "checking"
  | "upToDate"
  | "available"
  | "downloading"
  | "downloaded"
  | "error";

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
