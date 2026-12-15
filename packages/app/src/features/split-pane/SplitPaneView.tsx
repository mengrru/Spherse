import { useCallback } from "react";
import { ReadOnlyContentBrowser } from "../content-browser";
import { PageTransition } from "../../components/PageTransition";
import { useProjectCtx } from "../../context/project-context";
import { tabKey } from "../../lib/tab-target";
import { useReturnSplit } from "./hooks";
import { useSplitPaneStore } from "./store";
import type { SplitTarget } from "./target";

export function SplitPaneView({ target }: { target: SplitTarget }) {
  const { projectId } = useProjectCtx();
  const close = useCallback(() => useSplitPaneStore.getState().closeSplit(projectId), [projectId]);
  const openFile = useCallback(
    (path: string) => useSplitPaneStore.getState().openSplit(projectId, { kind: "file", path }),
    [projectId],
  );
  const returnSplit = useReturnSplit();
  const key = `${projectId}:${tabKey(target)}`;

  switch (target.kind) {
    case "file":
      return (
        <PageTransition
          transitionKey={key}
          duration="view"
          className="flex h-full min-h-0 flex-1 flex-col overflow-hidden"
        >
          <ReadOnlyContentBrowser
            key={key}
            filePath={target.path}
            onClose={close}
            onOpenFile={openFile}
            onNotFound={close}
            onUnsplit={returnSplit}
            container="split-pane"
          />
        </PageTransition>
      );
    default:
      return null;
  }
}
