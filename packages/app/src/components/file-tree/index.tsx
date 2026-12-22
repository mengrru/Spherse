import { useCallback, useMemo, useRef, useState } from "react";
import type { ChangeEvent, DragEvent } from "react";
import { useI18n } from "@spherse/i18n/react";
import { cn } from "@/lib/utils";
import { useProjectCtx } from "../../context/project-context";
import { useProjectRpc, useResourceClient } from "../../lib/use-connection";
import { useProjectDirectory } from "../../queries/content";
import { useDelayedLoading } from "../../hooks/use-delayed-loading";
import { useFileTreeController } from "./hooks/useFileTreeController";
import { buildTreeItems } from "./tree-model";
import { hasFileDrag, extractDroppedFiles } from "./dnd";
import { FileTreeItem } from "./FileTreeNode";
import { FileTreeProvider } from "./file-tree-context";
import { InlineNameInput } from "./InlineNameInput";
import { DeleteConfirmDialog } from "./DeleteConfirmDialog";

export interface FileTreeProps {
  selectedFilePath?: string;
  onSelectFile: (filePath: string) => void;
  onDeleted?: (path: string) => void;
  onRenamed?: (from: string, to: string) => void;
  onFloatFile?: (filePath: string) => void;
  floatedFilePaths?: Set<string>;
  onSplitFile?: (filePath: string) => void;
  splitFilePath?: string | null;
  rootPath?: string;
  emptyLabel?: string;
  readOnly?: boolean;
  uploadsEnabled?: boolean;
}

export function FileTree({
  selectedFilePath,
  onSelectFile,
  onDeleted,
  onRenamed,
  onFloatFile,
  floatedFilePaths,
  onSplitFile,
  splitFilePath,
  rootPath,
  emptyLabel,
  readOnly,
  uploadsEnabled,
}: FileTreeProps) {
  const { t } = useI18n();
  const { projectId } = useProjectCtx();
  const rpc = useProjectRpc(projectId);
  const resources = useResourceClient(projectId);
  const basePath = rootPath ?? "";
  const ctrl = useFileTreeController(rpc, resources, onDeleted, projectId, onRenamed);
  const rootQuery = useProjectDirectory(projectId, rpc, basePath);
  const showRootLoading = useDelayedLoading(rootQuery.isPending);
  const items = useMemo(
    () => (rootQuery.data ? buildTreeItems(rootQuery.data, basePath) : []),
    [rootQuery.data, basePath],
  );

  const dropFiles = uploadsEnabled && !readOnly ? ctrl.uploadFiles : undefined;

  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const uploadDirRef = useRef("");
  const handlePickUploadFiles = useCallback((dirPath: string) => {
    uploadDirRef.current = dirPath;
    uploadInputRef.current?.click();
  }, []);
  const pickUploadFiles = dropFiles ? handlePickUploadFiles : undefined;
  const handleUploadInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (files.length > 0) {
      void dropFiles?.(uploadDirRef.current, files);
    }
  };

  const [dropTargetDir, setDropTargetDir] = useState<string | null>(null);
  const rootDragHandlers = dropFiles
    ? {
        onDragOver: (e: DragEvent) => {
          if (!hasFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setDropTargetDir(basePath);
        },
        onDragLeave: (e: DragEvent) => {
          if (!hasFileDrag(e.dataTransfer)) return;
          const related = e.relatedTarget;
          if (related instanceof Node && e.currentTarget.contains(related)) return;
          setDropTargetDir(null);
        },
        onDrop: (e: DragEvent) => {
          if (!hasFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          setDropTargetDir(null);
          dropFiles(basePath, extractDroppedFiles(e.dataTransfer));
        },
      }
    : {};

  const ctxValue = {
    projectId,
    rpc,
    selectedFilePath,
    expandedPaths: ctrl.expandedPaths,
    creating: ctrl.creating,
    renaming: ctrl.renaming,
    selectFile: onSelectFile,
    toggleDir: ctrl.toggleDir,
    requestCreate: ctrl.requestCreate,
    submitCreate: ctrl.submitCreate,
    cancelCreate: ctrl.cancelCreate,
    requestDelete: ctrl.requestDelete,
    requestRename: ctrl.requestRename,
    submitRename: ctrl.submitRename,
    cancelRename: ctrl.cancelRename,
    pickUploadFiles,
    onFloatFile,
    floatedFilePaths,
    onSplitFile,
    splitFilePath,
    readOnly,
    dropFiles,
    dropTargetDir,
    setDropTargetDir,
  };

  return (
    <div
      className={cn(
        "flex flex-col gap-px text-xs",
        dropTargetDir === basePath && "rounded-sm bg-sidebar-accent ring-1 ring-sidebar-ring",
      )}
      {...rootDragHandlers}
    >
      {rootQuery.isPending ? (
        showRootLoading ? (
          <p className="px-2 text-xs text-sidebar-foreground/70 animate-[sp-fade-in_130ms_ease-out_both] motion-reduce:animate-none">
            {t("common.loading")}
          </p>
        ) : null
      ) : items.length === 0 ? (
        <p className="px-2 text-xs text-sidebar-foreground/70">{emptyLabel ?? t("file-tree.empty")}</p>
      ) : (
        <FileTreeProvider value={ctxValue}>
          {items.map((item) => (
            <FileTreeItem key={item.path} item={item} depth={0} />
          ))}
        </FileTreeProvider>
      )}
      {!readOnly && ctrl.creating && ctrl.creating.parentPath === basePath && (
        <InlineNameInput
          depth={0}
          onSubmit={(name) =>
            ctrl.submitCreate(ctrl.creating!.parentPath, ctrl.creating!.action, name)
          }
          onCancel={ctrl.cancelCreate}
        />
      )}
      {!readOnly && (
        <DeleteConfirmDialog
          target={ctrl.deleteTarget}
          onConfirm={ctrl.confirmDelete}
          onCancel={ctrl.cancelDelete}
        />
      )}
      {dropFiles && (
        <input
          ref={uploadInputRef}
          type="file"
          multiple
          hidden
          onChange={handleUploadInputChange}
        />
      )}
    </div>
  );
}
