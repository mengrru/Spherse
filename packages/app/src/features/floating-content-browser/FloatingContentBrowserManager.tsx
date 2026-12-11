import { Suspense } from "react";
import { useProjectCtx } from "../../context/project-context";
import { useFloatingContentBrowserStore } from "./store";
import { lazyWithRetry } from "../../lib/lazy-with-retry";

const FloatingContentBrowserContainer = lazyWithRetry(() =>
  import("./FloatingContentBrowserContainer").then((m) => ({
    default: m.FloatingContentBrowserContainer,
  })),
);

export function FloatingContentBrowserManager() {
  const { projectId } = useProjectCtx();
  const windows = useFloatingContentBrowserStore((s) =>
    projectId ? s.byProject[projectId] : undefined,
  );

  if (!projectId || !windows) return null;

  const entries = Object.values(windows);
  if (entries.length === 0) return null;

  return (
    <Suspense fallback={null}>
      {entries.map((w) => (
        <FloatingContentBrowserContainer key={`${projectId}:${w.filePath}`} projectId={projectId} window={w} />
      ))}
    </Suspense>
  );
}
