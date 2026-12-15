import { useState } from "react";
import { FolderCogIcon } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router";
import { useI18n } from "@spherse/i18n/react";
import { FileTree } from "../../components/file-tree";
import { AiReadDenylistDialog } from "./AiReadDenylistDialog";
import {
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
} from "../../components/ui/sidebar";
import { useProjectCtx } from "../../context/project-context";
import { useCloseDeletedFileTabs } from "../tabs";
import { useFeature } from "../../lib/use-feature";
import { useDispatchAction } from "../../ui-sdk";
import { useFloatedFilePaths } from "../floating-content-browser";
import { useCloseDeletedSplit, useCloseSplit, useOpenSplit, useSplitPaneAvailable, useSplitTarget } from "../split-pane";

export function UserFilePanel() {
  const { projectId } = useProjectCtx();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const dispatchAction = useDispatchAction();
  const [aiDenylistOpen, setAiDenylistOpen] = useState(false);
  const { t } = useI18n();
  const contentPath = searchParams.get("path") ?? undefined;
  const uploadEnabled = useFeature("file-upload");
  const floatEnabled = useFeature("floating-content-browser");
  const floatedFilePaths = useFloatedFilePaths(projectId);

  const handleSelectFile = (filePath: string) => {
    if (!projectId) return;
    navigate(`/project/${projectId}/content?path=${encodeURIComponent(filePath)}`);
  };

  const closeDeletedFileTabs = useCloseDeletedFileTabs();
  const closeDeletedSplit = useCloseDeletedSplit();
  const splitAvailable = useSplitPaneAvailable();
  const splitTarget = useSplitTarget();
  const splitFilePath = splitTarget?.kind === "file" ? splitTarget.path : null;
  const openSplit = useOpenSplit();
  const closeSplit = useCloseSplit();

  const handleFileDeleted = (path: string) => {
    closeDeletedSplit(path);
    closeDeletedFileTabs(path);
  };

  const handleFileRenamed = (from: string) => {
    closeDeletedSplit(from);
    closeDeletedFileTabs(from);
  };

  const handleSplitFile = (path: string) => {
    if (splitFilePath === path) closeSplit();
    else openSplit({ kind: "file", path });
  };

  return (
    <>
      <div className="border-b border-sidebar-border p-2">
        <SidebarGroup className="px-0 py-0">
          <SidebarGroupLabel className="h-7 px-0 text-[0.6875rem] font-semibold tracking-wide uppercase">
            {t("project-panel.files")}
          </SidebarGroupLabel>
          <SidebarGroupAction
            className="top-1 right-0"
            onClick={() => setAiDenylistOpen(true)}
            title={t("project-panel.aiReadDenylistTooltip")}
          >
            <FolderCogIcon />
          </SidebarGroupAction>
          <SidebarGroupContent>
            <FileTree
              selectedFilePath={contentPath}
              onSelectFile={handleSelectFile}
              onDeleted={handleFileDeleted}
              onRenamed={handleFileRenamed}
              floatedFilePaths={floatEnabled ? floatedFilePaths : undefined}
              onFloatFile={
                floatEnabled
                  ? (path) => {
                      if (floatedFilePaths.has(path)) void dispatchAction("unfloatContent", { path });
                      else void dispatchAction("floatContent", { path });
                    }
                  : undefined
              }
              onSplitFile={splitAvailable ? handleSplitFile : undefined}
              splitFilePath={splitAvailable ? splitFilePath : undefined}
              uploadsEnabled={uploadEnabled}
            />
          </SidebarGroupContent>
        </SidebarGroup>
      </div>
      <AiReadDenylistDialog open={aiDenylistOpen} onOpenChange={setAiDenylistOpen} />
    </>
  );
}
