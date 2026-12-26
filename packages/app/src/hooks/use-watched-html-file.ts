import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import { statProjectFile } from "../queries/project-file-stat";
import { useBusSubscription } from "./useBusSubscription";

const RELOAD_DEBOUNCE_MS = 300;

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/");
}

function makePathKey(projectId: string, path: string | null | undefined): string | null {
  return path ? `${projectId}:${path}` : null;
}

export interface UseWatchedHtmlFileOptions {
  projectId: string;
  path: string | null | undefined;
  watchPath?: string | null;
  rpc?: ProjectRpcClient | null;
  verifyWithStat?: boolean;
  onWatchChangeWhenMissing?: () => void;
  onFileMissing?: () => void;
}

export function useWatchedHtmlFile({
  projectId,
  path,
  watchPath,
  rpc = null,
  verifyWithStat = false,
  onWatchChangeWhenMissing,
  onFileMissing,
}: UseWatchedHtmlFileOptions) {
  const pathKey = makePathKey(projectId, path);
  const [reloadKey, setReloadKey] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [verifiedKey, setVerifiedKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [trackedKey, setTrackedKey] = useState(pathKey);

  if (trackedKey !== pathKey) {
    setTrackedKey(pathKey);
    setLoadError(false);
    setFailedKey(null);
  }

  const effectiveWatchPath = path ?? watchPath ?? null;
  const watchPathRef = useRef(effectiveWatchPath);
  const activePathRef = useRef(path);
  const rpcRef = useRef(rpc);
  const onMissingChangeRef = useRef(onWatchChangeWhenMissing);
  const onFileMissingRef = useRef(onFileMissing);
  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const probeGenRef = useRef(0);

  useEffect(() => {
    watchPathRef.current = effectiveWatchPath;
  }, [effectiveWatchPath]);

  useEffect(() => {
    activePathRef.current = path;
  }, [path]);

  useEffect(() => {
    rpcRef.current = rpc;
  }, [rpc]);

  useEffect(() => {
    onMissingChangeRef.current = onWatchChangeWhenMissing;
  }, [onWatchChangeWhenMissing]);

  useEffect(() => {
    onFileMissingRef.current = onFileMissing;
  }, [onFileMissing]);

  useEffect(() => {
    probeGenRef.current += 1;
    return () => {
      probeGenRef.current += 1;
      if (reloadTimerRef.current) {
        clearTimeout(reloadTimerRef.current);
        reloadTimerRef.current = null;
      }
    };
  }, [projectId, effectiveWatchPath]);

  useEffect(() => {
    if (!verifyWithStat || !rpc || !path || !pathKey) return;
    let cancelled = false;
    setLoadError(false);

    void statProjectFile(rpc, path)
      .then((exists) => {
        if (cancelled) return;
        if (exists) {
          setVerifiedKey(pathKey);
          setFailedKey(null);
        } else {
          setVerifiedKey((prev) => (prev === pathKey ? null : prev));
          setFailedKey(pathKey);
          setLoadError(true);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setVerifiedKey((prev) => (prev === pathKey ? null : prev));
        setFailedKey(pathKey);
        setLoadError(true);
      });

    return () => {
      cancelled = true;
    };
  }, [verifyWithStat, rpc, path, pathKey, reloadKey]);

  useBusSubscription(projectId, "fs-watch", (_type, payload) => {
    const target = watchPathRef.current;
    if (!target) return;
    const changedPath = normalizePath((payload as { path?: string } | null)?.path ?? "");
    if (changedPath !== normalizePath(target)) return;
    if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    reloadTimerRef.current = setTimeout(() => {
      reloadTimerRef.current = null;
      const activePath = activePathRef.current;
      if (!activePath) {
        onMissingChangeRef.current?.();
        return;
      }
      setLoadError(false);
      setFailedKey(null);
      setReloadKey((k) => k + 1);
      const onMissing = onFileMissingRef.current;
      const currentRpc = rpcRef.current;
      if (onMissing && currentRpc) {
        const gen = probeGenRef.current;
        void statProjectFile(currentRpc, activePath)
          .then((exists) => {
            if (!exists && probeGenRef.current === gen) {
              onMissing();
            }
          })
          .catch(() => {});
      }
    }, RELOAD_DEBOUNCE_MS);
  });

  const refresh = useCallback(() => {
    setLoadError(false);
    setFailedKey(null);
    setReloadKey((k) => k + 1);
  }, []);

  const markLoadError = useCallback(() => {
    setLoadError(true);
  }, []);

  return {
    reloadKey,
    loadError: verifyWithStat ? loadError || (pathKey !== null && failedKey === pathKey) : loadError,
    readyToRenderFrame: verifyWithStat ? pathKey !== null && verifiedKey === pathKey : Boolean(path),
    refresh,
    markLoadError,
  };
}
