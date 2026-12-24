import type { ProjectRpcClient } from "../../lib/rpc/typed";
import { useWatchedHtmlFile } from "../../hooks/use-watched-html-file";

export function usePanelReload(projectId: string, rpc: ProjectRpcClient | null, path: string) {
  return useWatchedHtmlFile({
    projectId,
    rpc,
    path,
    verifyWithStat: true,
  });
}
