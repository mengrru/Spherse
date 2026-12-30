import type { Viewport } from "../../hooks/use-viewport";
import { ContentView } from "../content-browser/ContentView";
import { classifyFileKind } from "../content-browser/file-kind";
import { useContentFile } from "../content-browser/hooks/useContentFile";
import { useContentRefreshKey } from "../content-browser/hooks/useContentRefreshKey";
import { useProjectRpc } from "../../lib/use-connection";

export type QuickLinkAction = "panel" | "float" | "navigate";

export function resolveQuickLinkAction(viewport: Viewport, floatEnabled: boolean): QuickLinkAction {
  if (viewport === "narrow") return "panel";
  if (floatEnabled) return "float";
  return "navigate";
}

interface QuickLinkPanelProps {
  projectId: string;
  path: string;
}

export function QuickLinkPanel({ projectId, path }: QuickLinkPanelProps) {
  const rpc = useProjectRpc(projectId);
  const { content, binary, loading, error, dataUpdatedAt } = useContentFile(projectId, rpc, path);
  const { refreshKey } = useContentRefreshKey(path, dataUpdatedAt);

  const { isMarkdown, isHtml, isImage, isVideo } = classifyFileKind(path);

  return (
    <div
      data-chat-quick-link-panel
      className="absolute inset-x-0 top-full z-30 flex h-[35dvh] flex-col border-b border-border bg-background shadow-lg"
    >
      <ContentView
        filePath={path}
        content={content}
        binary={binary}
        loading={loading}
        error={error}
        isMarkdown={isMarkdown}
        isHtml={isHtml}
        isImage={isImage}
        isVideo={isVideo}
        htmlView="preview"
        isEditing={false}
        editedContent=""
        onEditedContentChange={() => {}}
        refreshKey={refreshKey}
      />
    </div>
  );
}
