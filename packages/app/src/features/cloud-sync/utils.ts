import { useCallback, useEffect, useState } from "react";
import { useHostBridge } from "../../context/host-bridge-context";
import type { CloudAuthState } from "../../lib/host-bridge";

export function formatSyncBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"] as const;
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const digits = idx === 0 ? 0 : value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[idx]}`;
}

export function useCloudAuthState(active: boolean): {
  state: CloudAuthState;
  retry: () => void;
} {
  const bridge = useHostBridge();
  const auth = bridge.auth;
  const [state, setState] = useState<CloudAuthState>(() =>
    auth ? { status: "loading" } : { status: "signed-out" },
  );

  useEffect(() => {
    if (!auth) return;
    let mounted = true;
    const unsubscribe = auth.onAuthStateChange((next) => {
      if (mounted) setState(next);
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [auth]);

  useEffect(() => {
    if (!active || !auth) return;
    let mounted = true;
    void auth
      .getAuthState()
      .then((initial) => {
        if (mounted) setState(initial);
      })
      .catch(() => {
        if (mounted) setState({ status: "error", code: "network" });
      });
    return () => {
      mounted = false;
    };
  }, [active, auth]);

  const retry = useCallback(() => {
    if (!auth) return;
    setState({ status: "loading" });
    void auth
      .refreshAuthState()
      .then((next) => setState(next))
      .catch(() => setState({ status: "error", code: "network" }));
  }, [auth]);

  return {
    state: auth ? state : { status: "signed-out" },
    retry,
  };
}
