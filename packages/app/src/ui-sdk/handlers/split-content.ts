import { registerAction } from "../registry";
import { isFeatureEnabled } from "../../lib/feature-registry";
import { useSplitPaneStore } from "../../features/split-pane/store";

registerAction("splitContent", (params, ctx) => {
  const { path } = params as { path?: string };
  if (!path || typeof path !== "string") return;

  if (!isFeatureEnabled("content-split-pane", ctx.featureEnv)) {
    ctx.navigate(`/project/${ctx.projectId}/content?path=${encodeURIComponent(path)}`);
    return;
  }

  useSplitPaneStore.getState().openSplit(ctx.projectId, { kind: "file", path });
});
