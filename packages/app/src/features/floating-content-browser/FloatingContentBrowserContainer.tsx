import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { FloatingFrame } from "../../components/floating-frame";
import { FindScopeRoot } from "../content-browser";
import { ContentView } from "../content-browser/ContentView";
import { classifyFileKind } from "../content-browser/file-kind";
import { useContentFile } from "../content-browser/hooks/useContentFile";
import { useContentRefreshKey } from "../content-browser/hooks/useContentRefreshKey";
import { useApiClient } from "../../lib/use-connection";
import { useFloatingContentBrowserStore, type FloatingContentWindow } from "./store";

interface FloatingContentBrowserContainerProps {
  projectId: string;
  window: FloatingContentWindow;
}

export function FloatingContentBrowserContainer({
  projectId,
  window: floatWindow,
}: FloatingContentBrowserContainerProps) {
  const { filePath, position, size } = floatWindow;
  const navigate = useNavigate();
  const client = useApiClient(projectId);
  const { content, binary, loading, error, dataUpdatedAt } = useContentFile(projectId, client, filePath);
  const { refreshKey } = useContentRefreshKey(filePath, dataUpdatedAt);
  const closeFloat = useFloatingContentBrowserStore((s) => s.closeFloat);
  const setPosition = useFloatingContentBrowserStore((s) => s.setPosition);
  const setSize = useFloatingContentBrowserStore((s) => s.setSize);

  useEffect(() => {
    if (!loading && content === null && error) {
      closeFloat(projectId, filePath);
    }
  }, [loading, content, error, closeFloat, projectId, filePath]);

  const { isMarkdown, isHtml, isImage } = classifyFileKind(filePath);
  const fileName = filePath.split("/").pop() ?? filePath;

  return createPortal(
    <FloatingFrame
      hookPrefix="content"
      title={fileName}
      position={position}
      size={size}
      onPositionCommit={(pos) => setPosition(projectId, filePath, pos)}
      onSizeCommit={(newSize, pos) => setSize(projectId, filePath, newSize, pos)}
      onClose={() => closeFloat(projectId, filePath)}
      onExpand={() => {
        closeFloat(projectId, filePath);
        navigate(`/project/${projectId}/content?path=${encodeURIComponent(filePath)}`);
      }}
    >
      <FindScopeRoot className="flex h-full flex-col">
        <ContentView
          filePath={filePath}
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
          container="floating-content"
        />
      </FindScopeRoot>
    </FloatingFrame>,
    document.body,
  );
}
