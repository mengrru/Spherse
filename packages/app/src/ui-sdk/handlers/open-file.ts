import { registerAction } from "../registry";
import { isFeatureEnabled } from "../../lib/feature-registry";
import { useFloatingContentBrowserStore } from "../../features/floating-content-browser/store";
import { useSplitPaneStore } from "../../features/split-pane/store";

registerAction("openFile", (params, ctx) => {
  const { path, float, split } = params as { path: string; float?: boolean; split?: boolean };
  if (!path || typeof path !== "string") return;

  if (float && isFeatureEnabled("floating-content-browser", ctx.featureEnv)) {
    useFloatingContentBrowserStore.getState().openFloat(ctx.projectId, path);
    return;
  }

  if (split && isFeatureEnabled("content-split-pane", ctx.featureEnv)) {
    useSplitPaneStore.getState().openSplit(ctx.projectId, { kind: "file", path });
    return;
  }

  ctx.navigate(
    `/project/${ctx.projectId}/content?path=${encodeURIComponent(path)}`,
  );
});
