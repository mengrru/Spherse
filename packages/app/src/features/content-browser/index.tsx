import { useI18n } from "@spherse/i18n/react";
import { XIcon } from "lucide-react";
import { Button } from "../../components/ui/button";
import { useProjectCtx } from "../../context/project-context";
import { useProjectRpc } from "../../lib/use-connection";
import { useViewport } from "../../hooks/use-viewport";
import { useTabsDisabled } from "../tabs";
import { ConflictBanner } from "./ConflictBanner";
import { ConfirmDialogs } from "./ConfirmDialogs";
import { ContentBody } from "./ContentBody";
import { Header } from "./Header";
import { FindScopeRoot } from "./FindScopeRoot";
import { useContentEditor } from "./hooks/useContentEditor";
import { useContentFile } from "./hooks/useContentFile";
import { useContentViewState } from "./hooks/useContentViewState";
import { useLeaveGuard } from "./hooks/useLeaveGuard";

export { ReadOnlyContentBrowser } from "./ReadOnlyContentBrowser";
export { FindScopeRoot } from "./FindScopeRoot";

export interface ContentBrowserProps {
  filePath: string;
  onBack: () => void;
  onClose: () => void;
  onSplit?: () => void;
}

export function ContentBrowser({ filePath, onBack, onClose, onSplit }: ContentBrowserProps) {
  const { t } = useI18n();
  const { projectId } = useProjectCtx();
  const rpc = useProjectRpc(projectId);
  const viewport = useViewport();
  const tabsDisabled = useTabsDisabled();
  const file = useContentFile(projectId, rpc, filePath);
  const view = useContentViewState({ filePath, ...file });
  const editor = useContentEditor({
    rpc,
    projectId,
    filePath,
    content: file.content,
    setContent: file.setContent,
  });
  const leaveGuard = useLeaveGuard(editor.isDirty);

  const isEditable = !view.isImage && !view.isVideo && !file.binary && !file.error;
  const hideHeader = viewport === "narrow" && view.isHtml && !editor.isEditing;
  const showFloatingClose = hideHeader && tabsDisabled;
  const effectiveView = hideHeader ? { ...view, htmlView: "preview" as const } : view;

  return (
    <FindScopeRoot data-content-browser className="relative flex h-full flex-col">
      {!hideHeader && (
        <Header
          filePath={filePath}
          isHtml={view.isHtml}
          htmlView={view.htmlView}
          findable={view.findable}
          findDisabled={view.findDisabled}
          findOpen={view.findOpen}
          editing={{
            isDirty: editor.isDirty,
            isEditing: editor.isEditing,
            isEditable,
            disabled: file.loading || file.content === null,
            saving: editor.saving,
            onEnter: editor.enterEdit,
            onCancel: editor.cancelEdit,
            onSave: () => void editor.save(),
          }}
          onBack={onBack}
          onSplit={onSplit}
          onClose={onClose}
          onHtmlViewChange={view.setHtmlView}
          onRefresh={view.refresh}
          onFindToggle={view.toggleFind}
        />
      )}
      {showFloatingClose && (
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          data-content-browser-float-close
          className="absolute top-[calc(0.75rem+var(--sp-safe-top))] end-[calc(0.75rem+var(--sp-safe-right))] rtl:end-[calc(0.75rem+var(--sp-safe-left))] z-20 rounded-full border border-border/80 bg-background/80 text-foreground shadow-sm backdrop-blur-sm after:absolute after:-inset-1.5 hover:bg-background/95 active:scale-95"
          onClick={onClose}
          title={t("common.close")}
          aria-label={t("common.close")}
        >
          <XIcon />
        </Button>
      )}
      {editor.conflict && editor.isEditing && (
        <ConflictBanner
          onKeep={() => editor.setConflict(false)}
          onReload={() => void editor.reloadFromDisk()}
        />
      )}
      {editor.saveError && (
        <div className="border-b border-destructive/20 bg-destructive/10 px-4 py-2 text-sm break-words text-destructive">
          {t("content-browser.saveFailed", { error: editor.saveError })}
        </div>
      )}
      <ContentBody
        filePath={filePath}
        content={file.content}
        binary={file.binary}
        loading={file.loading}
        error={file.error}
        view={effectiveView}
        isEditing={editor.isEditing}
        editedContent={editor.editedContent}
        onEditedContentChange={editor.setEditedContent}
      />
      <ConfirmDialogs
        showLeaveConfirm={leaveGuard.open}
        showCancelConfirm={editor.showCancelConfirm}
        onLeaveOpenChange={leaveGuard.onOpenChange}
        onCancelOpenChange={editor.setShowCancelConfirm}
        onConfirmLeave={leaveGuard.confirm}
        onConfirmCancel={editor.confirmCancel}
      />
    </FindScopeRoot>
  );
}
