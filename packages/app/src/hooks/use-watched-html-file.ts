import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import { useBusSubscription } from "./useBusSubscription";

const RELOAD_DEBOUNCE_MS = 300;

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/");
}

export interface UseWatchedHtmlFileOptions {
  projectId: string;
  path: string | null | undefined;
  watchPath?: string | null;
  rpc?: ProjectRpcClient | null;
  verifyWithStat?: boolean;
  onWatchChangeWhenMissing?: () => void;
}

export function useWatchedHtmlFile({
  projectId,
  path,
  watchPath,
  rpc = null,
  verifyWithStat = false,
  onWatchChangeWhenMissing,
}: UseWatchedHtmlFileOptions) {
  const [reloadKey, setReloadKey] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [verifiedPath, setVerifiedPath] = useState<string | null>(null);
  const [failedPath, setFailedPath] = useState<string | null>(null);
  const [trackedPath, setTrackedPath] = useState(path);

  if (trackedPath !== path) {
    setTrackedPath(path);
    setLoadError(false);
    setFailedPath(null);
  }

  const effectiveWatchPath = path ?? watchPath ?? null;
  const watchPathRef = useRef(effectiveWatchPath);
  const activePathRef = useRef(path);
  const onMissingChangeRef = useRef(onWatchChangeWhenMissing);
  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    watchPathRef.current = effectiveWatchPath;
  }, [effectiveWatchPath]);

  useEffect(() => {
    activePathRef.current = path;
  }, [path]);

  useEffect(() => {
    onMissingChangeRef.current = onWatchChangeWhenMissing;
  }, [onWatchChangeWhenMissing]);

  useEffect(() => {
    if (!verifyWithStat || !rpc || !path) return;
    let cancelled = false;
    setLoadError(false);

    void rpc
      .call("content.stat", { path })
      .then((stat) => {
        if (cancelled) return;
        if (!stat.isDirectory) {
          setVerifiedPath(path);
          setFailedPath(null);
        } else {
          setVerifiedPath((prev) => (prev === path ? null : prev));
          setFailedPath(path);
          setLoadError(true);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setVerifiedPath((prev) => (prev === path ? null : prev));
        setFailedPath(path);
        setLoadError(true);
      });

    return () => {
      cancelled = true;
    };
  }, [verifyWithStat, rpc, path, reloadKey]);

  useBusSubscription(projectId, "fs-watch", (_type, payload) => {
    const target = watchPathRef.current;
    if (!target) return;
    const changedPath = normalizePath((payload as { path?: string } | null)?.path ?? "");
    if (changedPath !== normalizePath(target)) return;
    if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    reloadTimerRef.current = setTimeout(() => {
      if (!activePathRef.current) {
        onMissingChangeRef.current?.();
        return;
      }
      setLoadError(false);
      setFailedPath(null);
      setReloadKey((k) => k + 1);
    }, RELOAD_DEBOUNCE_MS);
  });

  useEffect(() => {
    return () => {
      if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    };
  }, []);

  const refresh = useCallback(() => {
    setLoadError(false);
    setFailedPath(null);
    setReloadKey((k) => k + 1);
  }, []);

  const markLoadError = useCallback(() => {
    setLoadError(true);
  }, []);

  const isFailed = loadError || (path != null && failedPath === path);

  return {
    reloadKey,
    loadError: isFailed,
    readyToRenderFrame: verifyWithStat ? verifiedPath === path && !isFailed : !isFailed,
    refresh,
    markLoadError,
  };
}
