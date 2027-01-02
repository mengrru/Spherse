import { getPointer, type Pointer } from "../hooks/use-pointer";
import { getViewport, type Viewport } from "../hooks/use-viewport";
import type { ReleaseChannel, Surface } from "./host-bridge";

export type FeatureName =
  | "settings"
  | "agent-dialog"
  | "agent-trigger"
  | "agent-mcp"
  | "agent-mcp-stdio"
  | "agent-memory"
  | "agent-tool-run-command"
  | "floating-chat"
  | "floating-content-browser"
  | "content-split-pane"
  | "text-selection-session"
  | "browser"
  | "floating-browser"
  | "open-project"
  | "close-project"
  | "open-project-folder"
  | "project-zip-import"
  | "project-export"
  | "project-delete"
  | "browser-quick-start"
  | "project-marketplace"
  | "skill-marketplace"
  | "skill-local-install"
  | "prompt-marketplace"
  | "file-upload"
  | "file-download"
  | "preview-asset-download"
  | "open-file-external"
  | "mobile-access"
  | "desktop-prefs"
  | "debug-tools"
  | "app-updater"
  | "pwa-cache-update"
  | "remote-connection"
  | "cloud-auth"
  | "cloud-sync"
  | "cloud-sync-open";

export interface FeatureEnv {
  surface: Surface;
  viewport: Viewport;
  pointer: Pointer;
  channel?: ReleaseChannel;
  runtimeCapabilities?: ReadonlySet<string> | null;
}

export interface FeatureRule {
  readonly surfaces: ReadonlySet<Surface>;
  readonly viewport?: Viewport;
  readonly pointer?: Pointer;
  readonly channels?: ReadonlySet<ReleaseChannel>;
  readonly requiresRuntime?: readonly string[];
}

const DESKTOP_ONLY: ReadonlySet<Surface> = new Set<Surface>(["desktop"]);
const WEB_ONLY: ReadonlySet<Surface> = new Set<Surface>(["web"]);
const BROWSER_ONLY: ReadonlySet<Surface> = new Set<Surface>(["browser"]);
const LOCAL_HOST: ReadonlySet<Surface> = new Set<Surface>(["desktop", "browser"]);
const SERVER_BACKED: ReadonlySet<Surface> = new Set<Surface>(["desktop", "web"]);
const ALL_SURFACES: ReadonlySet<Surface> = new Set<Surface>(["desktop", "web", "browser"]);

export const FEATURE_RULES: Record<FeatureName, FeatureRule> = {
  settings: { surfaces: ALL_SURFACES },
  "agent-dialog": { surfaces: ALL_SURFACES },
  "agent-trigger": { surfaces: ALL_SURFACES, requiresRuntime: ["triggers.listProject"] },
  "agent-mcp": { surfaces: SERVER_BACKED, requiresRuntime: ["agents.getMcp"] },
  "agent-mcp-stdio": { surfaces: SERVER_BACKED },
  "agent-memory": { surfaces: ALL_SURFACES, requiresRuntime: ["agents.getMemoryConfig"] },
  "agent-tool-run-command": { surfaces: SERVER_BACKED },
  "floating-chat": { surfaces: ALL_SURFACES, viewport: "wide" },
  "floating-content-browser": { surfaces: ALL_SURFACES, viewport: "wide" },
  "content-split-pane": { surfaces: ALL_SURFACES, viewport: "wide" },
  "text-selection-session": { surfaces: ALL_SURFACES, pointer: "fine" },
  browser: { surfaces: DESKTOP_ONLY },
  "floating-browser": { surfaces: DESKTOP_ONLY, viewport: "wide" },
  "open-project": { surfaces: LOCAL_HOST },
  "close-project": { surfaces: DESKTOP_ONLY },
  "open-project-folder": { surfaces: DESKTOP_ONLY },
  "project-zip-import": {
    surfaces: BROWSER_ONLY,
    requiresRuntime: ["browser.importProject"],
  },
  "project-export": { surfaces: BROWSER_ONLY },
  "project-delete": {
    surfaces: BROWSER_ONLY,
    requiresRuntime: ["browser.deleteProject"],
  },
  "browser-quick-start": {
    surfaces: BROWSER_ONLY,
    requiresRuntime: ["browser.createProject"],
  },
  "project-marketplace": {
    surfaces: LOCAL_HOST,
    requiresRuntime: ["marketplace.projects", "marketplace.installProject"],
  },
  "skill-marketplace": {
    surfaces: ALL_SURFACES,
    requiresRuntime: ["skills.listMarketplace", "skills.installMarketplace"],
  },
  "skill-local-install": { surfaces: DESKTOP_ONLY, requiresRuntime: ["skills.install"] },
  "prompt-marketplace": { surfaces: ALL_SURFACES, requiresRuntime: ["marketplace.prompts"] },
  "file-upload": { surfaces: ALL_SURFACES },
  "file-download": { surfaces: SERVER_BACKED },
  "preview-asset-download": { surfaces: BROWSER_ONLY },
  "open-file-external": { surfaces: DESKTOP_ONLY },
  "mobile-access": { surfaces: DESKTOP_ONLY },
  "desktop-prefs": { surfaces: DESKTOP_ONLY },
  "debug-tools": { surfaces: DESKTOP_ONLY },
  "app-updater": { surfaces: DESKTOP_ONLY },
  "pwa-cache-update": { surfaces: WEB_ONLY },
  "remote-connection": { surfaces: WEB_ONLY },
  "cloud-auth": { surfaces: BROWSER_ONLY },
  "cloud-sync": {
    surfaces: BROWSER_ONLY,
    requiresRuntime: ["sync.getStatus"],
  },
  "cloud-sync-open": {
    surfaces: BROWSER_ONLY,
    requiresRuntime: ["sync.listCloudSpaces", "sync.pullCloudSpace"],
  },
};

export function matchesRuntimeCapabilities(
  required: readonly string[] | undefined,
  runtimeCapabilities: ReadonlySet<string> | null | undefined,
): boolean {
  if (!required || required.length === 0) return true;
  if (runtimeCapabilities == null) return false;
  for (const cap of required) {
    if (!runtimeCapabilities.has(cap)) return false;
  }
  return true;
}

export function isStaticFeatureEnabled(
  feature: FeatureName,
  env: Omit<FeatureEnv, "runtimeCapabilities">,
): boolean {
  const rule = FEATURE_RULES[feature];
  if (!rule.surfaces.has(env.surface)) return false;
  if (rule.channels !== undefined && !rule.channels.has(env.channel ?? "prod")) return false;
  if (rule.viewport !== undefined && env.viewport !== rule.viewport) return false;
  if (rule.pointer !== undefined && env.pointer !== rule.pointer) return false;
  return true;
}

export function isFeatureEnabled(feature: FeatureName, env: FeatureEnv): boolean {
  if (!isStaticFeatureEnabled(feature, env)) return false;
  return matchesRuntimeCapabilities(FEATURE_RULES[feature].requiresRuntime, env.runtimeCapabilities);
}

export function getFeatureEnv(
  surface: Surface,
  runtimeCapabilities?: ReadonlySet<string> | null,
  channel?: ReleaseChannel,
): FeatureEnv {
  return {
    surface,
    viewport: getViewport(),
    pointer: getPointer(),
    ...(channel !== undefined ? { channel } : {}),
    ...(runtimeCapabilities !== undefined ? { runtimeCapabilities } : {}),
  };
}
