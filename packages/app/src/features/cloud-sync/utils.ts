import { useEffect, useState } from "react";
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

export function useCloudAuthState(active: boolean): CloudAuthState {
  const bridge = useHostBridge();
  const auth = bridge.auth;
  const [state, setState] = useState<CloudAuthState>(() =>
    auth ? { status: "loading" } : { status: "signed-out" },
  );

  useEffect(() => {
    if (!active || !auth) return;
    let mounted = true;
    const unsubscribe = auth.onAuthStateChange((next) => {
      if (mounted) setState(next);
    });
    void auth.getAuthState().then((initial) => {
      if (mounted) setState(initial);
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [active, auth]);

  return auth ? state : { status: "signed-out" };
}
