import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { MAX_PROJECT_ZIP_BYTES, PROJECT_ZIP_ERROR_CODES } from "@spherse/contracts";
import { useI18n } from "@spherse/i18n/react";
import { useHostBridge } from "../../context/host-bridge-context";
import type { ProjectExportMode } from "../../lib/host-bridge";
import { useAppStore } from "../../stores/app-store";
import { buildProjectRoute } from "./use-project-actions";

function extractZipErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === "string") return direct;
  const nested = (err as { data?: unknown }).data;
  if (nested && typeof nested === "object") {
    const nestedCode = (nested as { code?: unknown }).code;
    if (typeof nestedCode === "string") return nestedCode;
  }
  return undefined;
}

export function useProjectZipActions() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const bridge = useHostBridge();
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const importingRef = useRef(false);
  const exportingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleImportZipFile = async (file: File) => {
    const importProjectZip = bridge.browserProject?.importProjectZip;
    if (!importProjectZip || importingRef.current) return;
    if (file.size > MAX_PROJECT_ZIP_BYTES) {
      toast.error(t("project-panel.importZipTooLarge"));
      return;
    }

    importingRef.current = true;
    if (mountedRef.current) setImporting(true);
    const toastId = toast.loading(t("project-panel.importZipLoading"));
    try {
      const result = await importProjectZip(file);
      if (!result?.projectId) {
        throw new Error("project import returned no id");
      }
      await useAppStore.getState().refreshProjects(bridge);
      const imported = useAppStore.getState().projects.get(result.projectId);
      toast.success(t("project-panel.importZipSuccess"), { id: toastId });
      if (mountedRef.current && imported) {
        await useAppStore.getState().setActiveProject(bridge, result.projectId);
        if (mountedRef.current) {
          navigate(buildProjectRoute(result.projectId, imported.lastRoute));
        }
      }
    } catch (err) {
      console.error("[project-panel] failed to import project zip:", err);
      const code = extractZipErrorCode(err);
      if (code === PROJECT_ZIP_ERROR_CODES.FILE_TOO_LARGE) {
        toast.error(t("project-panel.importZipTooLarge"), { id: toastId });
      } else if (code === PROJECT_ZIP_ERROR_CODES.MISSING_PROJECT_CONFIG) {
        toast.error(t("project-panel.importZipMissingConfig"), { id: toastId });
      } else if (code === PROJECT_ZIP_ERROR_CODES.QUOTA_EXCEEDED) {
        toast.error(t("project-panel.importZipQuotaExceeded"), { id: toastId });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        toast.error(t("project-panel.importZipFailed", { message }), { id: toastId });
      }
    } finally {
      importingRef.current = false;
      if (mountedRef.current) setImporting(false);
    }
  };

  const exportProjectForBackup = async (
    projectId: string,
    mode: ProjectExportMode = "full",
  ): Promise<{ filename: string }> => {
    const exportProjectZip = bridge.browserProject?.exportProjectZip;
    if (!exportProjectZip) {
      throw new Error("Space backup is not available on this host");
    }
    if (exportingRef.current) {
      throw new Error("Another space backup is already in progress");
    }

    exportingRef.current = true;
    if (mountedRef.current) setExporting(true);
    try {
      const result = await exportProjectZip(projectId, mode);
      if (!result?.filename) {
        throw new Error("Space backup returned no filename");
      }
      return { filename: result.filename };
    } finally {
      exportingRef.current = false;
      if (mountedRef.current) setExporting(false);
    }
  };

  const handleExportProject = async (projectId: string, mode: ProjectExportMode = "full") => {
    if (!bridge.browserProject?.exportProjectZip || exportingRef.current) return;

    const toastId = toast.loading(
      mode === "template"
        ? t("project-panel.exportProjectTemplateLoading")
        : t("project-panel.exportProjectLoading"),
    );
    try {
      const result = await exportProjectForBackup(projectId, mode);
      toast.success(
        mode === "template"
          ? t("project-panel.exportProjectTemplateSuccess", { filename: result.filename })
          : t("project-panel.exportProjectSuccess", { filename: result.filename }),
        { id: toastId },
      );
    } catch (err) {
      console.error("[project-panel] failed to export project zip:", err);
      const message = err instanceof Error ? err.message : String(err);
      toast.error(t("project-panel.exportProjectFailed", { message }), { id: toastId });
    }
  };

  return { importing, exporting, handleImportZipFile, handleExportProject, exportProjectForBackup };
}
