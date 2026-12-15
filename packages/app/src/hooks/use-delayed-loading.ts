import { useEffect, useState } from "react";

export const DEFAULT_LOADING_DELAY_MS = 150;

export function useDelayedLoading(loading: boolean, delayMs = DEFAULT_LOADING_DELAY_MS): boolean {
  const [elapsed, setElapsed] = useState(false);

  if (!loading && elapsed) {
    setElapsed(false);
  }

  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => {
      setElapsed(true);
    }, delayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [loading, delayMs]);

  return loading && elapsed;
}
