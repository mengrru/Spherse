import { useRef } from "react";
import { useI18n } from "@spherse/i18n/react";
import { toast } from "sonner";
import { CopyIcon, MoreHorizontalIcon, PencilIcon, RefreshCwIcon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "../../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { fileBasename } from "../../lib/file-name";
import { EditControls, type HeaderEditing } from "./EditControls";

interface NarrowHeaderProps {
  filePath: string;
  findable: boolean;
  findDisabled?: boolean;
  findOpen?: boolean;
  editing?: HeaderEditing;
  onClose: () => void;
  onRefresh: () => void;
  onFindToggle: () => void;
}

export function NarrowHeader({
  filePath,
  findable,
  findDisabled = false,
  findOpen = false,
  editing,
  onClose,
  onRefresh,
  onFindToggle,
}: NarrowHeaderProps) {
  const { t } = useI18n();
  const openingFindRef = useRef(false);
  const isEditing = editing?.isEditing ?? false;

  const handleCopyPath = () => {
    void navigator.clipboard
      ?.writeText(filePath)
      .then(() => {
        toast.success(t("content-browser.pathCopied"));
      })
      .catch(() => {});
  };

  return (
    <div className="flex items-center gap-2 border-b border-border bg-background px-3 py-1.5">
      <span
        className="min-w-0 flex-1 truncate font-mono text-sm text-muted-foreground"
        title={filePath}
      >
        {editing?.isDirty && <span className="me-1 text-primary">●</span>}
        {fileBasename(filePath)}
      </span>
      <div className="flex shrink-0 items-center gap-1">
        {isEditing && editing ? (
          <EditControls editing={editing} size="lg" />
        ) : (
          <>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-lg"
                    title={t("content-browser.moreActions")}
                    aria-label={t("content-browser.moreActions")}
                  />
                }
              >
                <MoreHorizontalIcon />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-auto min-w-36"
                finalFocus={() => {
                  if (openingFindRef.current) {
                    openingFindRef.current = false;
                    return false;
                  }
                  return true;
                }}
              >
                {editing?.isEditable && (
                  <DropdownMenuItem
                    className="min-h-9"
                    disabled={editing.disabled}
                    onClick={editing.onEnter}
                  >
                    <PencilIcon />
                    {t("common.edit")}
                  </DropdownMenuItem>
                )}
                {findable && (
                  <DropdownMenuItem
                    className="min-h-9"
                    disabled={findDisabled}
                    onClick={() => {
                      if (!findOpen) openingFindRef.current = true;
                      onFindToggle();
                    }}
                  >
                    <SearchIcon />
                    {t("content-browser.find.placeholder")}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem className="min-h-9" onClick={onRefresh}>
                  <RefreshCwIcon />
                  {t("content-browser.refresh")}
                </DropdownMenuItem>
                <DropdownMenuItem className="min-h-9" onClick={handleCopyPath}>
                  <CopyIcon />
                  {t("content-browser.copyPath")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              onClick={onClose}
              title={t("common.close")}
              aria-label={t("common.close")}
            >
              <XIcon />
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
