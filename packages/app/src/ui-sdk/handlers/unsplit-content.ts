import { registerAction } from "../registry";
import { useSplitPaneStore } from "../../features/split-pane/store";

registerAction("unsplitContent", (_params, ctx) => {
  useSplitPaneStore.getState().closeSplit(ctx.projectId);
});
