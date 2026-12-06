import { useMemo } from "react";
import { useFeature } from "../../lib/use-feature";
import { useFloatingContentBrowserStore } from "./store";

const EMPTY_SET: Set<string> = new Set();

export function useFloatedFilePaths(projectId: string): Set<string> {
  const enabled = useFeature("floating-content-browser");
  const windows = useFloatingContentBrowserStore((s) =>
    projectId ? s.byProject[projectId] : undefined,
  );
  return useMemo(
    () => (enabled && windows ? new Set(Object.keys(windows)) : EMPTY_SET),
    [enabled, windows],
  );
}
