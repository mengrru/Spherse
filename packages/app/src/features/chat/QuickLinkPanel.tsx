import { useEffect, useState } from "react";
import type { Viewport } from "../../hooks/use-viewport";
import { ContentView } from "../content-browser/ContentView";
import { classifyFileKind } from "../content-browser/file-kind";
import { useContentFile } from "../content-browser/hooks/useContentFile";
import { useApiClient } from "../../lib/use-connection";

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
  const client = useApiClient(projectId);
  const { content, binary, loading, error, dataUpdatedAt } = useContentFile(projectId, client, path);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    setRefreshKey((k) => k + 1);
  }, [dataUpdatedAt, path]);

  const { isMarkdown, isHtml, isImage } = classifyFileKind(path);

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
        htmlView="preview"
        isEditing={false}
        editedContent=""
        onEditedContentChange={() => {}}
        refreshKey={refreshKey}
      />
    </div>
  );
}
