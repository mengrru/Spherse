import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiClient } from "../../lib/api";
import { useBusSubscription } from "../../hooks/useBusSubscription";

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/");
}

export function usePanelReload(projectId: string, client: ApiClient | null, path: string) {
  const [reloadKey, setReloadKey] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [fileAvailable, setFileAvailable] = useState<boolean | null>(null);

  const pathRef = useRef(path);
  useEffect(() => {
    pathRef.current = path;
  }, [path]);

  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    setLoadError(false);

    void client
      .stat(path)
      .then((stat) => {
        if (cancelled) return;
        const ok = !stat.isDirectory;
        setFileAvailable(ok);
        if (!ok) setLoadError(true);
      })
      .catch(() => {
        if (cancelled) return;
        setFileAvailable(false);
        setLoadError(true);
      });

    return () => {
      cancelled = true;
    };
  }, [client, path, reloadKey]);

  useBusSubscription(projectId, "fs-watch", (_type, payload) => {
    const current = pathRef.current;
    if (!current) return;
    const changedPath = normalizePath((payload as { path?: string } | null)?.path ?? "");
    if (changedPath !== normalizePath(current)) return;
    if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    reloadTimerRef.current = setTimeout(() => {
      setLoadError(false);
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
    setReloadKey((k) => k + 1);
  }, []);

  const markLoadError = useCallback(() => {
    setLoadError(true);
  }, []);

  return {
    reloadKey,
    loadError: loadError || fileAvailable === false,
    readyToRenderFrame: fileAvailable === true && !loadError,
    refresh,
    markLoadError,
  };
}
