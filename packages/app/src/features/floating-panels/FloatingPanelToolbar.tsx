import type { PointerEvent } from "react";
import { EyeOffIcon, GripHorizontalIcon, RotateCcwIcon, RotateCwIcon } from "lucide-react";
import { useI18n } from "@spherse/i18n/react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../../components/ui/context-menu";
import { cn } from "../../lib/utils";
import type { ToolbarPlacement } from "./defaults";

interface FloatingPanelToolbarProps {
  label: string;
  placement: ToolbarPlacement;
  hiding: boolean;
  onPointerDown: (e: PointerEvent) => void;
  onContextMenuOpenChange: (open: boolean) => void;
  onRefresh: () => void;
  onResetLayout: () => void;
  onHide: () => void;
}

export function FloatingPanelToolbar({
  label,
  placement,
  hiding,
  onPointerDown,
  onContextMenuOpenChange,
  onRefresh,
  onResetLayout,
  onHide,
}: FloatingPanelToolbarProps) {
  const { t } = useI18n();
  const placementClass =
    placement === "top"
      ? "bottom-full pb-0.5"
      : placement === "bottom"
        ? "top-full pt-0.5"
        : "top-1 inset-x-1";

  return (
    <div
      data-floating-panel-toolbar-wrap
      data-placement={placement}
      className={cn("absolute inset-x-0 z-20 flex items-center", placementClass)}
    >
      <ContextMenu onOpenChange={onContextMenuOpenChange}>
        <ContextMenuTrigger
          render={
            <div
              data-floating-panel-titlebar
              className="flex h-7 w-full cursor-move touch-none select-none items-center gap-1.5 rounded-md border border-border/80 bg-popover/95 px-2 text-popover-foreground shadow-sm backdrop-blur-sm"
              onPointerDown={onPointerDown}
            />
          }
        >
          <GripHorizontalIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-start text-xs font-medium">{label}</span>
          <div className="ms-auto flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              data-floating-panel-action
              className="inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              aria-label={t("floating-panel.refresh")}
              title={t("floating-panel.refresh")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onRefresh}
            >
              <RotateCwIcon className="size-3" />
            </button>
            <button
              type="button"
              data-floating-panel-action
              disabled={hiding}
              className="inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-50"
              aria-label={t("floating-panel.hide")}
              title={t("floating-panel.hide")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onHide}
            >
              <EyeOffIcon className="size-3" />
            </button>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onClick={onRefresh}>
            <RotateCwIcon />
            {t("floating-panel.refresh")}
          </ContextMenuItem>
          <ContextMenuItem onClick={onResetLayout}>
            <RotateCcwIcon />
            {t("floating-panel.resetPosition")}
          </ContextMenuItem>
          <ContextMenuItem disabled={hiding} onClick={onHide}>
            <EyeOffIcon />
            {t("floating-panel.hide")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </div>
  );
}
