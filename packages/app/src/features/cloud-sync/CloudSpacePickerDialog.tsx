import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { CloudDownloadIcon, LoaderCircleIcon } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@spherse/i18n/react";
import { useHostBridge } from "../../context/host-bridge-context";
import type { GlobalRpcClient } from "../../lib/rpc/typed";
import { pullCloudSpace, useCloudSpaces } from "../../queries/cloud-sync";
import { useAppStore } from "../../stores/app-store";
import { useAppUiStore } from "../../stores/app-ui-store";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { buildProjectRoute } from "../project-panel/use-project-actions";
import { formatSyncBytes, useCloudAuthState } from "./utils";

export function CloudSpacePickerDialog({
  open,
  onOpenChange,
  rpc,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rpc: GlobalRpcClient;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const bridge = useHostBridge();
  const openSettings = useAppUiStore((s) => s.openSettings);
  const { state: authState, retry: retryAuth } = useCloudAuthState(open);
  const isSignedIn = authState.status === "signed-in";
  const spacesQuery = useCloudSpaces(rpc, open && isSignedIn);
  const [busyId, setBusyId] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const navigateToLocalProject = async (projectId: string) => {
    await useAppStore.getState().refreshProjects(bridge);
    const project = useAppStore.getState().projects.get(projectId);
    if (!mountedRef.current || !openRef.current) return;
    await useAppStore.getState().setActiveProject(bridge, projectId);
    if (!mountedRef.current || !openRef.current) return;
    onOpenChange(false);
    navigate(buildProjectRoute(projectId, project?.lastRoute));
  };

  const handleOpenLocal = async (spaceId: string, projectId: string) => {
    if (busyId !== null) return;
    setBusyId(spaceId);
    try {
      await navigateToLocalProject(projectId);
    } catch (err) {
      toast.error(
        t("cloud-sync.picker.pullFailed", { message: (err as Error).message ?? "" }),
      );
    } finally {
      if (mountedRef.current) setBusyId(null);
    }
  };

  const handlePull = async (cloudSpaceId: string) => {
    if (busyId !== null) return;
    setBusyId(cloudSpaceId);
    try {
      const result = await pullCloudSpace(rpc, cloudSpaceId);
      await navigateToLocalProject(result.projectId);
    } catch (err) {
      toast.error(
        t("cloud-sync.picker.pullFailed", { message: (err as Error).message ?? "" }),
      );
    } finally {
      if (mountedRef.current) setBusyId(null);
    }
  };

  const spaces = spacesQuery.data?.spaces ?? [];
  const boundProjects = spacesQuery.data?.boundProjects ?? {};

  const renderBody = () => {
    if (authState.status === "loading") {
      return (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {t("cloud-sync.picker.loading")}
        </p>
      );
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
        <div className="flex flex-col items-center gap-3 py-8">
          <p className="text-sm text-muted-foreground">{t("cloud-sync.authError")}</p>
          <Button type="button" size="sm" variant="outline" onClick={retryAuth}>
            {t("cloud-sync.picker.retry")}
          </Button>
        </div>
      );
    }
    if (spacesQuery.isPending) {
      return (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {t("cloud-sync.picker.loading")}
        </p>
      );
    }
    if (spacesQuery.isError) {
      return (
        <div className="flex flex-col items-center gap-3 py-8">
          <p className="text-sm text-muted-foreground">{t("cloud-sync.picker.loadFailed")}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => void spacesQuery.refetch()}>
            {t("cloud-sync.picker.retry")}
          </Button>
        </div>
      );
    }
    if (spaces.length === 0) {
      return (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {t("cloud-sync.picker.empty")}
        </p>
      );
    }
    return (
      <ul className="space-y-2">
        {spaces.map((space) => {
          const localProjectId = boundProjects[space.id];
          const pulling = busyId === space.id;
          return (
            <li
              key={space.id}
              className="flex items-center justify-between gap-3 rounded-md border border-border p-3"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  <p className="truncate text-sm font-medium text-foreground">{space.name}</p>
                  {localProjectId && (
                    <Badge variant="secondary">{t("cloud-sync.picker.alreadyLocal")}</Badge>
                  )}
                </div>
                <p className="text-2xs text-muted-foreground">
                  {t("cloud-sync.picker.meta", {
                    files: space.activeFileCount,
                    size: formatSyncBytes(space.storageBytes),
                  })}
                </p>
              </div>
              {localProjectId ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busyId !== null}
                  onClick={() => void handleOpenLocal(space.id, localProjectId)}
                >
                  {t("cloud-sync.picker.open")}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  disabled={busyId !== null}
                  onClick={() => void handlePull(space.id)}
                >
                  {pulling && <LoaderCircleIcon className="me-1.5 size-3.5 animate-spin" />}
                  {pulling ? t("cloud-sync.picker.pulling") : t("cloud-sync.picker.pull")}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CloudDownloadIcon className="size-4" />
            {t("cloud-sync.picker.title")}
          </DialogTitle>
        </DialogHeader>
        {renderBody()}
      </DialogContent>
    </Dialog>
  );
}
