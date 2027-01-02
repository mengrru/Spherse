import { CloudOffIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useI18n } from "@spherse/i18n/react";
import type {
  SyncConflictChoiceContract,
  SyncPhaseContract,
  SyncStatusSnapshotContract,
} from "@spherse/contracts";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { CloudSyncConflictList } from "./CloudSyncConflictList";
import { formatSyncBytes } from "./utils";

type ConfirmAction = null | "unbind" | "delete";

function phaseBadgeVariant(
  phase: SyncPhaseContract,
): "default" | "secondary" | "destructive" | "outline" {
  switch (phase) {
    case "idle":
      return "secondary";
    case "syncing":
      return "default";
    case "paused_deleted":
    case "paused_forbidden":
    case "error":
      return "destructive";
    default:
      return "outline";
  }
}

interface CloudSyncBoundPanelProps {
  status: SyncStatusSnapshotContract;
  anyBusy: boolean;
  syncing: boolean;
  confirmAction: ConfirmAction;
  onConfirmActionChange: (next: ConfirmAction) => void;
  onSyncNow: () => void;
  onResolveConflict: (canonicalPath: string, choice: SyncConflictChoiceContract) => void;
  onOpenConflictFile: (path: string) => void;
  onUnbind: () => void;
  onDeleteCloud: () => void;
}

export function CloudSyncBoundPanel({
  status,
  anyBusy,
  syncing,
  confirmAction,
  onConfirmActionChange,
  onSyncNow,
  onResolveConflict,
  onOpenConflictFile,
  onUnbind,
  onDeleteCloud,
}: CloudSyncBoundPanelProps) {
  const { t } = useI18n();

  const phaseLabel = (phase: SyncPhaseContract): string => {
    switch (phase) {
      case "idle":
        return t("cloud-sync.status.idle");
      case "syncing":
        return t("cloud-sync.status.syncing");
      case "paused_deleted":
        return t("cloud-sync.status.pausedDeleted");
      case "paused_forbidden":
        return t("cloud-sync.status.pausedForbidden");
      case "error":
        return t("cloud-sync.status.error");
      default:
        return t("cloud-sync.status.unbound");
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2 rounded-md border border-border p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-2xs text-muted-foreground">{t("cloud-sync.spaceName")}</p>
            <p className="truncate text-sm font-medium text-foreground">
              {status.cloudSpaceName ?? status.cloudSpaceId}
            </p>
          </div>
          <Badge variant={phaseBadgeVariant(status.phase)}>{phaseLabel(status.phase)}</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground">
          <span>{t("cloud-sync.revision", { revision: status.lastSyncedRevision })}</span>
          <span>
            {status.lastSyncedAt
              ? t("cloud-sync.lastSynced", {
                  time: new Date(status.lastSyncedAt).toLocaleString(),
                })
              : t("cloud-sync.neverSynced")}
          </span>
          {status.quota && (
            <span>
              {t("cloud-sync.quota", {
                used: formatSyncBytes(status.quota.usedBytes),
                total: formatSyncBytes(status.quota.maxUserBytes),
              })}
            </span>
          )}
        </div>
        {status.lastError && (
          <p className="text-xs text-destructive">{status.lastError.message}</p>
        )}
        {status.phase === "paused_deleted" && (
          <p className="text-xs text-destructive">{t("cloud-sync.pausedDeleted.notice")}</p>
        )}
        {status.phase === "paused_forbidden" && (
          <p className="text-xs text-destructive">{t("cloud-sync.pausedForbidden.notice")}</p>
        )}
        <div className="pt-1">
          <Button
            type="button"
            size="sm"
            disabled={
              anyBusy ||
              status.phase === "syncing" ||
              status.phase === "paused_deleted" ||
              status.phase === "paused_forbidden"
            }
            onClick={onSyncNow}
          >
            <RefreshCwIcon className="me-1.5 size-3.5" />
            {syncing || status.phase === "syncing"
              ? t("cloud-sync.syncing")
              : t("cloud-sync.syncNow")}
          </Button>
        </div>
      </div>

      <CloudSyncConflictList
        conflicts={status.pendingConflicts}
        disabled={anyBusy}
        onResolve={onResolveConflict}
        onOpenFile={onOpenConflictFile}
      />

      {status.skippedOversized.length > 0 && (
        <section className="space-y-1.5 rounded-md border border-border bg-muted/40 p-3">
          <h3 className="text-xs font-medium text-foreground">
            {t("cloud-sync.oversized.title", { count: status.skippedOversized.length })}
          </h3>
          <ul className="space-y-1 text-2xs text-muted-foreground">
            {status.skippedOversized.map((item) => (
              <li key={item.path} className="flex items-center justify-between gap-2">
                <span className="truncate">{item.path}</span>
                <span className="shrink-0">{formatSyncBytes(item.sizeBytes)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="space-y-2 border-t border-border pt-3">
        {confirmAction ? (
          <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3">
            <p className="text-xs text-foreground">
              {confirmAction === "delete"
                ? t("cloud-sync.deleteCloudConfirm")
                : t("cloud-sync.unbindConfirm")}
            </p>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={anyBusy}
                onClick={() => {
                  if (confirmAction === "delete") onDeleteCloud();
                  else onUnbind();
                }}
              >
                {t("cloud-sync.confirm")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={anyBusy}
                onClick={() => onConfirmActionChange(null)}
              >
                {t("cloud-sync.cancel")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={anyBusy}
              onClick={() => onConfirmActionChange("unbind")}
            >
              <CloudOffIcon className="me-1.5 size-3.5" />
              {t("cloud-sync.unbind")}
            </Button>
            {status.role === "owner" && status.phase !== "paused_deleted" && (
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={anyBusy}
                onClick={() => onConfirmActionChange("delete")}
              >
                <Trash2Icon className="me-1.5 size-3.5" />
                {t("cloud-sync.deleteCloud")}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
