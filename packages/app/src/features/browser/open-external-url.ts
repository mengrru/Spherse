import { useCallback } from "react";
import { useNavigate, type NavigateFunction } from "react-router";
import { useHostBridge } from "../../context/host-bridge-context";
import { useProjectCtx } from "../../context/project-context";
import { getFeatureEnv, isFeatureEnabled, type FeatureEnv } from "../../lib/feature-registry";
import { useBrowserStore } from "./store";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export function isLoopbackUrl(url: string): boolean {
  try {
    const hostname = new URL(url).hostname.replace(/^\[|\]$/g, "");
    return LOOPBACK_HOSTS.has(hostname);
  } catch {
    return false;
  }
}

export interface OpenExternalUrlOptions {
  projectId: string;
  featureEnv: FeatureEnv;
  navigate: NavigateFunction;
  openExternal: (url: string) => Promise<void>;
}

export function openExternalUrl(url: string, opts: OpenExternalUrlOptions): void {
  if (isLoopbackUrl(url)) {
    if (isFeatureEnabled("floating-browser", opts.featureEnv)) {
      useBrowserStore.getState().openFloat(opts.projectId, url);
      return;
    }
    if (isFeatureEnabled("browser", opts.featureEnv)) {
      opts.navigate(`/project/${opts.projectId}/browser?url=${encodeURIComponent(url)}`);
      return;
    }
  }
  void opts.openExternal(url);
}

export function useOpenExternalLink(): (url: string) => void {
  const bridge = useHostBridge();
  const navigate = useNavigate();
  const { projectId } = useProjectCtx();
  return useCallback(
    (url: string) =>
      openExternalUrl(url, {
        projectId,
        featureEnv: getFeatureEnv(bridge.surface),
        navigate,
        openExternal: bridge.openExternal,
      }),
    [bridge.surface, bridge.openExternal, navigate, projectId],
  );
}
