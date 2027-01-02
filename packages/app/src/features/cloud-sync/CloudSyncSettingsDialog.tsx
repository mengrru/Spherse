import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { CloudIcon } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@spherse/i18n/react";
import type { SyncConflictChoiceContract } from "@spherse/contracts";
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
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { CloudSyncBoundPanel } from "./CloudSyncBoundPanel";
import { CloudSyncUnboundPanel } from "./CloudSyncUnboundPanel";
import { useCloudAuthState } from "./utils";

type PendingAction = null | "enable" | "bind" | "sync" | "unbind" | "delete";
type ConfirmAction = null | "unbind" | "delete";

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
  const { state: authState, retry: retryAuth } = useCloudAuthState(open);
  const isSignedIn = authState.status === "signed-in";
  const statusQuery = useCloudSyncStatus(projectId, rpc, open && isSignedIn);
  const status = statusQuery.data;
  const isUnbound = Boolean(status && (status.phase === "unbound" || !status.cloudSpaceId));
  const spacesQuery = useCloudSpaces(globalRpc, open && isSignedIn && isUnbound);

  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [resolvingPath, setResolvingPath] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      setConfirmAction(null);
    }
  }, [open]);

  const anyBusy = pendingAction !== null || resolvingPath !== null;

  const runAction = async (
    action: Exclude<PendingAction, null>,
    fn: () => Promise<void>,
    successMsg: string,
  ) => {
    if (anyBusy) return;
    setPendingAction(action);
    try {
      await fn();
      if (mountedRef.current) setConfirmAction(null);
      toast.success(successMsg);
    } catch (err) {
      toast.error(t("cloud-sync.toast.failed", { message: (err as Error).message ?? "" }));
    } finally {
      if (mountedRef.current) setPendingAction(null);
    }
  };

  const handleResolveConflict = async (
    canonicalPath: string,
    choice: SyncConflictChoiceContract,
  ) => {
    if (anyBusy) return;
    setResolvingPath(canonicalPath);
    try {
      await resolveSyncConflict(projectId, rpc, canonicalPath, choice);
      toast.success(t("cloud-sync.conflicts.resolved"));
    } catch (err) {
      toast.error(t("cloud-sync.toast.failed", { message: (err as Error).message ?? "" }));
    } finally {
      if (mountedRef.current) setResolvingPath(null);
    }
  };

  const handleOpenConflictFile = (path: string) => {
    onOpenChange(false);
    navigate(`/project/${projectId}/content?path=${encodeURIComponent(path)}`);
  };

  const unboundSpaces = (spacesQuery.data?.spaces ?? []).filter(
    (space) => !spacesQuery.data?.boundProjects[space.id],
  );

  const renderBody = () => {
    if (authState.status === "loading") {
      return <p className="py-6 text-center text-sm text-muted-foreground">{t("cloud-sync.loading")}</p>;
    }
    if (authState.status === "signed-out") {
      return (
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
      );
    }
    if (authState.status === "error") {
      return (
        <div className="space-y-3 rounded-md border border-border bg-muted/40 p-4 text-sm">
          <p className="text-muted-foreground">{t("cloud-sync.authError")}</p>
          <Button type="button" size="sm" variant="outline" onClick={retryAuth}>
            {t("cloud-sync.picker.retry")}
          </Button>
        </div>
      );
    }
    if (statusQuery.isPending) {
      return <p className="py-6 text-center text-sm text-muted-foreground">{t("cloud-sync.loading")}</p>;
    }
    if (statusQuery.isError || !status) {
      return (
        <div className="space-y-3 rounded-md border border-border bg-muted/40 p-4 text-sm">
          <p className="text-muted-foreground">{t("cloud-sync.loadStatusFailed")}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => void statusQuery.refetch()}>
            {t("cloud-sync.picker.retry")}
          </Button>
        </div>
      );
    }
    if (isUnbound) {
      return (
        <CloudSyncUnboundPanel
          unboundSpaces={unboundSpaces}
          busy={anyBusy}
          enabling={pendingAction === "enable"}
          binding={pendingAction === "bind"}
          onEnableNew={() =>
            void runAction(
              "enable",
              async () => {
                await enableCloudSync(projectId, rpc);
              },
              t("cloud-sync.toast.enabled"),
            )
          }
          onBindExisting={(spaceId) =>
            void runAction(
              "bind",
              async () => {
                await bindCloudSync(projectId, rpc, spaceId);
              },
              t("cloud-sync.toast.bound"),
            )
          }
        />
      );
    }
    return (
      <CloudSyncBoundPanel
        status={status}
        anyBusy={anyBusy}
        syncing={pendingAction === "sync"}
        confirmAction={confirmAction}
        onConfirmActionChange={setConfirmAction}
        onSyncNow={() =>
          void runAction(
            "sync",
            async () => {
              await triggerSyncNow(projectId, rpc);
            },
            t("cloud-sync.toast.synced"),
          )
        }
        onResolveConflict={(canonicalPath, choice) =>
          void handleResolveConflict(canonicalPath, choice)
        }
        onOpenConflictFile={handleOpenConflictFile}
        onUnbind={() =>
          void runAction(
            "unbind",
            () => unbindCloudSync(projectId, rpc),
            t("cloud-sync.toast.unbound"),
          )
        }
        onDeleteCloud={() =>
          void runAction(
            "delete",
            () => deleteCloudSpace(projectId, rpc),
            t("cloud-sync.toast.deleted"),
          )
        }
      />
    );
  };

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
        {renderBody()}
      </DialogContent>
    </Dialog>
  );
}
