import type { SdkContainer, SdkHostCapabilities, SdkHostInfo } from "@spherse/sdk";
import { getFeatureEnv, isFeatureEnabled } from "../lib/feature-registry";
import type { HostBridge, ThemeMode } from "../lib/host-bridge";
import type { Viewport } from "../hooks/use-viewport";

export type HostBaseSnapshot = Omit<SdkHostInfo, "container">;

export function resolveColorScheme(themePref: ThemeMode): "light" | "dark" {
  if (themePref === "light" || themePref === "dark") return themePref;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

export function buildHostCapabilities(
  bridge: HostBridge,
  runtimeCapabilities: ReadonlySet<string> | null | undefined,
  viewportOverride?: Viewport,
): SdkHostCapabilities {
  const baseEnv = getFeatureEnv(bridge.surface, runtimeCapabilities ?? null, bridge.channel);
  const env = viewportOverride ? { ...baseEnv, viewport: viewportOverride } : baseEnv;
  return {
    floatingChat: isFeatureEnabled("floating-chat", env),
    floatingContent: isFeatureEnabled("floating-content-browser", env),
    splitPane: isFeatureEnabled("content-split-pane", env),
    fileUpload: isFeatureEnabled("file-upload", env),
    fileDownload: Boolean(bridge.saveBlob || typeof document !== "undefined"),
    agentTrigger: isFeatureEnabled("agent-trigger", env),
    clipboardWrite:
      typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function",
  };
}

export function buildHostBaseSnapshot(
  bridge: HostBridge,
  input: {
    projectId: string;
    projectName: string;
    locale: string;
    colorScheme: "light" | "dark";
    viewport: Viewport;
    runtimeCapabilities?: ReadonlySet<string> | null;
  },
): HostBaseSnapshot {
  return {
    surface: bridge.surface,
    viewport: input.viewport,
    locale: input.locale,
    colorScheme: input.colorScheme,
    project: {
      id: input.projectId,
      name: input.projectName,
    },
    capabilities: buildHostCapabilities(bridge, input.runtimeCapabilities, input.viewport),
  };
}

export function withContainer(base: HostBaseSnapshot, container: SdkContainer): SdkHostInfo {
  return {
    ...base,
    container,
  };
}

export function sameHostBaseSnapshot(
  a: HostBaseSnapshot | null,
  b: HostBaseSnapshot | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.surface === b.surface
    && a.viewport === b.viewport
    && a.locale === b.locale
    && a.colorScheme === b.colorScheme
    && a.project.id === b.project.id
    && a.project.name === b.project.name
    && a.capabilities.floatingChat === b.capabilities.floatingChat
    && a.capabilities.floatingContent === b.capabilities.floatingContent
    && a.capabilities.splitPane === b.capabilities.splitPane
    && a.capabilities.fileUpload === b.capabilities.fileUpload
    && a.capabilities.fileDownload === b.capabilities.fileDownload
    && a.capabilities.agentTrigger === b.capabilities.agentTrigger
    && a.capabilities.clipboardWrite === b.capabilities.clipboardWrite
  );
}
