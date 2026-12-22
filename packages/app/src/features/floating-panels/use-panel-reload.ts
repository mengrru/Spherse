import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectRpcClient } from "../../lib/rpc/typed";
import { useBusSubscription } from "../../hooks/useBusSubscription";

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/");
}

export function usePanelReload(projectId: string, rpc: ProjectRpcClient | null, path: string) {
  const [reloadKey, setReloadKey] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [verifiedPath, setVerifiedPath] = useState<string | null>(null);
  const [failedPath, setFailedPath] = useState<string | null>(null);

  const pathRef = useRef(path);
  useEffect(() => {
    pathRef.current = path;
  }, [path]);

  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!rpc) return;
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
  }, [rpc, path, reloadKey]);

  useBusSubscription(projectId, "fs-watch", (_type, payload) => {
    const current = pathRef.current;
    if (!current) return;
    const changedPath = normalizePath((payload as { path?: string } | null)?.path ?? "");
    if (changedPath !== normalizePath(current)) return;
    if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    reloadTimerRef.current = setTimeout(() => {
      setLoadError(false);
      setFailedPath(null);
      setReloadKey((k) => k + 1);
    }, 300);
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

  const isFailed = loadError || failedPath === path;

  return {
    reloadKey,
    loadError: isFailed,
    readyToRenderFrame: verifiedPath === path && !isFailed,
    refresh,
    markLoadError,
  };
}
