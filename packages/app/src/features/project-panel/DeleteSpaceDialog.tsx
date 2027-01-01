import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangleIcon, CheckCircle2Icon, DownloadIcon, Loader2Icon } from "lucide-react";
import { useI18n } from "@spherse/i18n/react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { useProjectHasStreamingSession } from "../chat/runtime/selectors";

type DeletePhase = "idle" | "backing-up" | "backup-failed" | "backed-up" | "deleting";

export interface DeleteSpaceDialogProps {
  open: boolean;
  projectId: string | null;
  projectName: string;
  exporting?: boolean;
  onOpenChange: (open: boolean) => void;
  onDownloadBackup: (projectId: string) => Promise<{ filename: string }>;
  onConfirmDelete: (projectId: string, projectName: string) => Promise<void>;
}

export function DeleteSpaceDialog({
  open,
  projectId,
  projectName,
  exporting = false,
  onOpenChange,
  onDownloadBackup,
  onConfirmDelete,
}: DeleteSpaceDialogProps) {
  const { t } = useI18n();
  const checkboxId = useId();
  const hasStreamingSession = useProjectHasStreamingSession(open ? projectId : null);
  const [phase, setPhase] = useState<DeletePhase>("idle");
  const [backupFilename, setBackupFilename] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [backupConfirmed, setBackupConfirmed] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const attemptGenRef = useRef(0);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      inFlightRef.current = false;
      attemptGenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    attemptGenRef.current += 1;
    inFlightRef.current = false;
    setPhase("idle");
    setBackupFilename(null);
    setBackupError(null);
    setBackupConfirmed(false);
    setDeleteError(null);
  }, [open, projectId]);

  const busy = phase === "backing-up" || phase === "deleting";
  const canDelete = phase === "backed-up" && backupConfirmed && Boolean(projectId);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && (busy || inFlightRef.current)) return;
    onOpenChange(nextOpen);
  };

  const handleBackupClick = async () => {
    if (!projectId || busy || exporting || inFlightRef.current) return;
    inFlightRef.current = true;
    const gen = ++attemptGenRef.current;
    setPhase("backing-up");
    setBackupError(null);
    setDeleteError(null);
    setBackupConfirmed(false);
    try {
      const result = await onDownloadBackup(projectId);
      if (!mountedRef.current || attemptGenRef.current !== gen) return;
      if (!result?.filename) {
        throw new Error("Missing backup filename");
      }
      setBackupFilename(result.filename);
      setPhase("backed-up");
    } catch (err) {
      if (!mountedRef.current || attemptGenRef.current !== gen) return;
      const message = err instanceof Error ? err.message : String(err);
      setBackupFilename(null);
      setBackupError(message);
      setPhase("backup-failed");
    } finally {
      if (attemptGenRef.current === gen) {
        inFlightRef.current = false;
      }
    }
  };

  const handleDeleteClick = async () => {
    if (!projectId || !canDelete || inFlightRef.current) return;
    inFlightRef.current = true;
    const gen = ++attemptGenRef.current;
    setPhase("deleting");
    setDeleteError(null);
    try {
      await onConfirmDelete(projectId, projectName);
      if (!mountedRef.current || attemptGenRef.current !== gen) return;
      onOpenChange(false);
    } catch (err) {
      if (!mountedRef.current || attemptGenRef.current !== gen) return;
      const message = err instanceof Error ? err.message : String(err);
      setDeleteError(message);
      setPhase("backed-up");
    } finally {
      if (attemptGenRef.current === gen) {
        inFlightRef.current = false;
      }
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("project-panel.deleteDialog.title", { name: projectName })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("project-panel.deleteDialog.description")}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="flex flex-col gap-3 text-start">
          {hasStreamingSession && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-xs/relaxed text-destructive"
            >
              <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
              <span>{t("project-panel.deleteDialog.streamingWarning")}</span>
            </div>
          )}

          <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-3">
            <div className="text-xs font-medium text-foreground">
              {t("project-panel.deleteDialog.step1Title")}
            </div>
            <p className="text-xs/relaxed text-muted-foreground">
              {t("project-panel.deleteDialog.step1Description")}
            </p>
            {phase === "backed-up" || phase === "deleting" ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-2 text-xs">
                <div className="flex min-w-0 items-start gap-2 text-foreground">
                  <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-primary" />
                  <span className="break-all">
                    {t("project-panel.deleteDialog.backupReady", {
                      filename: backupFilename ?? "",
                    })}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy || exporting}
                  onClick={() => void handleBackupClick()}
                >
                  {t("project-panel.deleteDialog.redownloadBackup")}
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={busy || exporting || !projectId}
                    onClick={() => void handleBackupClick()}
                  >
                    {phase === "backing-up" ? (
                      <>
                        <Loader2Icon className="animate-spin" />
                        {t("project-panel.deleteDialog.downloadingBackup")}
                      </>
                    ) : (
                      <>
                        <DownloadIcon />
                        {phase === "backup-failed"
                          ? t("project-panel.deleteDialog.retryBackup")
                          : t("project-panel.deleteDialog.downloadBackup")}
                      </>
                    )}
                  </Button>
                </div>
                {phase === "backup-failed" && backupError && (
                  <p role="alert" className="text-xs/relaxed text-destructive">
                    {t("project-panel.deleteDialog.backupFailed", { message: backupError })}
                  </p>
                )}
              </div>
            )}
          </div>

          <div
            className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-3 data-[locked=true]:opacity-60"
            data-locked={phase !== "backed-up" && phase !== "deleting"}
          >
            <div className="text-xs font-medium text-foreground">
              {t("project-panel.deleteDialog.step2Title")}
            </div>
            <label
              htmlFor={checkboxId}
              className="flex cursor-pointer items-start gap-2 text-xs/relaxed text-foreground select-none has-disabled:cursor-not-allowed"
            >
              <input
                id={checkboxId}
                type="checkbox"
                checked={backupConfirmed}
                disabled={phase !== "backed-up"}
                onChange={(event) => setBackupConfirmed(event.target.checked)}
                className="mt-0.5 size-3.5 shrink-0 accent-primary"
              />
              <span>{t("project-panel.deleteDialog.confirmCheckbox")}</span>
            </label>
            {deleteError && (
              <p role="alert" className="text-xs/relaxed text-destructive">
                {t("project-panel.deleteDialog.deleteFailed", { message: deleteError })}
              </p>
            )}
          </div>
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={!canDelete}
            onClick={() => void handleDeleteClick()}
          >
            {phase === "deleting"
              ? t("project-panel.deleteDialog.deletingAction")
              : t("project-panel.deleteDialog.confirmAction")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
