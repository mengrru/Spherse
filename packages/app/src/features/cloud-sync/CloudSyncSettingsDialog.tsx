import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { CloudIcon, CloudOffIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@spherse/i18n/react";
import type { SyncConflictChoiceContract, SyncPhaseContract } from "@spherse/contracts";
import type { ProjectRpcClient } from "../../lib/rpc/typed";
import { useGlobalRpc } from "../../lib/use-connection";
import {
  bindCloudSync,
  deleteCloudSpace,
  enableCloudSync,
  resolveSyncConflict,
  triggerSyncNow,
  unbindCloudSync,
  useCloudSpaces,
  useCloudSyncStatus,
} from "../../queries/cloud-sync";
import { useAppUiStore } from "../../stores/app-ui-store";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { CloudSyncConflictList } from "./CloudSyncConflictList";
import { formatSyncBytes, useCloudAuthState } from "./utils";

type PendingAction = null | "enable" | "bind" | "sync" | "unbind" | "delete";
type ConfirmAction = null | "unbind" | "delete";

function phaseBadgeVariant(phase: SyncPhaseContract): "default" | "secondary" | "destructive" | "outline" {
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

export function CloudSyncSettingsDialog({
  projectId,
  rpc,
  open,
  onOpenChange,
}: {
  projectId: string;
  rpc: ProjectRpcClient;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const openSettings = useAppUiStore((s) => s.openSettings);
  const globalRpc = useGlobalRpc();
  const authState = useCloudAuthState(open);
  const statusQuery = useCloudSyncStatus(projectId, rpc, open);
  const status = statusQuery.data;
  const isSignedIn = authState.status === "signed-in";
  const isUnbound = !status || status.phase === "unbound" || !status.cloudSpaceId;
  const spacesQuery = useCloudSpaces(globalRpc, open && isSignedIn && isUnbound);

  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [resolvingPath, setResolvingPath] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirmAction(null);
      setPendingAction(null);
      setResolvingPath(null);
    }
  }, [open]);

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

  const runAction = async (
    action: Exclude<PendingAction, null>,
    fn: () => Promise<void>,
    successMsg: string,
  ) => {
    if (pendingAction !== null) return;
    setPendingAction(action);
    try {
      await fn();
      setConfirmAction(null);
      toast.success(successMsg);
    } catch (err) {
      toast.error(t("cloud-sync.toast.failed", { message: (err as Error).message ?? "" }));
    } finally {
      setPendingAction(null);
    }
  };

  const handleResolveConflict = async (
    canonicalPath: string,
    choice: SyncConflictChoiceContract,
  ) => {
    if (resolvingPath !== null) return;
    setResolvingPath(canonicalPath);
    try {
      await resolveSyncConflict(projectId, rpc, canonicalPath, choice);
      toast.success(t("cloud-sync.conflicts.resolved"));
    } catch (err) {
      toast.error(t("cloud-sync.toast.failed", { message: (err as Error).message ?? "" }));
    } finally {
      setResolvingPath(null);
    }
  };

  const handleOpenConflictFile = (path: string) => {
    onOpenChange(false);
    navigate(`/project/${projectId}/content?path=${encodeURIComponent(path)}`);
  };

  const unboundSpaces = (spacesQuery.data?.spaces ?? []).filter(
    (space) => !spacesQuery.data?.boundProjects[space.id],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CloudIcon className="size-4" />
            {t("cloud-sync.title")}
          </DialogTitle>
          <DialogDescription>{t("cloud-sync.description")}</DialogDescription>
        </DialogHeader>

        {authState.status === "signed-out" ? (
          <div className="space-y-3 rounded-md border border-border bg-muted/40 p-4 text-sm">
            <p className="text-muted-foreground">{t("cloud-sync.signInRequired")}</p>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                onOpenChange(false);
                openSettings("account");
              }}
            >
              {t("cloud-sync.openAccountSettings")}
            </Button>
          </div>
        ) : isUnbound ? (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2 rounded-md border border-border p-3">
              <Badge variant="outline">{t("cloud-sync.status.unbound")}</Badge>
              <Button
                type="button"
                size="sm"
                disabled={pendingAction !== null || !isSignedIn}
                onClick={() =>
                  void runAction(
                    "enable",
                    async () => {
                      await enableCloudSync(projectId, rpc);
                    },
                    t("cloud-sync.toast.enabled"),
                  )
                }
              >
                {pendingAction === "enable" ? t("cloud-sync.enabling") : t("cloud-sync.enableNew")}
              </Button>
            </div>

            {unboundSpaces.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground">
                  {t("cloud-sync.bindExisting")}
                </p>
                <ul className="space-y-1.5">
                  {unboundSpaces.map((space) => (
                    <li
                      key={space.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-border p-2.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground">{space.name}</p>
                        <p className="text-2xs text-muted-foreground">
                          {t("cloud-sync.picker.meta", {
                            files: space.activeFileCount,
                            size: formatSyncBytes(space.storageBytes),
                          })}
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pendingAction !== null}
                        onClick={() =>
                          void runAction(
                            "bind",
                            async () => {
                              await bindCloudSync(projectId, rpc, space.id);
                            },
                            t("cloud-sync.toast.bound"),
                          )
                        }
                      >
                        {pendingAction === "bind" ? t("cloud-sync.binding") : t("cloud-sync.bind")}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : (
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
                    pendingAction !== null ||
                    status.phase === "syncing" ||
                    status.phase === "paused_deleted" ||
                    status.phase === "paused_forbidden"
                  }
                  onClick={() =>
                    void runAction(
                      "sync",
                      async () => {
                        await triggerSyncNow(projectId, rpc);
                      },
                      t("cloud-sync.toast.synced"),
                    )
                  }
                >
                  <RefreshCwIcon className="me-1.5 size-3.5" />
                  {pendingAction === "sync" || status.phase === "syncing"
                    ? t("cloud-sync.syncing")
                    : t("cloud-sync.syncNow")}
                </Button>
              </div>
            </div>

            <CloudSyncConflictList
              conflicts={status.pendingConflicts}
              resolvingPath={resolvingPath}
              onResolve={(canonicalPath, choice) => void handleResolveConflict(canonicalPath, choice)}
              onOpenFile={handleOpenConflictFile}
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
                      disabled={pendingAction !== null}
                      onClick={() => {
                        if (confirmAction === "delete") {
                          void runAction(
                            "delete",
                            () => deleteCloudSpace(projectId, rpc),
                            t("cloud-sync.toast.deleted"),
                          );
                        } else {
                          void runAction(
                            "unbind",
                            () => unbindCloudSync(projectId, rpc),
                            t("cloud-sync.toast.unbound"),
                          );
                        }
                      }}
                    >
                      {t("cloud-sync.confirm")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={pendingAction !== null}
                      onClick={() => setConfirmAction(null)}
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
                    disabled={pendingAction !== null}
                    onClick={() => setConfirmAction("unbind")}
                  >
                    <CloudOffIcon className="me-1.5 size-3.5" />
                    {t("cloud-sync.unbind")}
                  </Button>
                  {status.role === "owner" && status.phase !== "paused_deleted" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={pendingAction !== null}
                      onClick={() => setConfirmAction("delete")}
                    >
                      <Trash2Icon className="me-1.5 size-3.5" />
                      {t("cloud-sync.deleteCloud")}
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
