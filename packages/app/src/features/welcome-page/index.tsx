import { useEffect, useRef, useState } from "react";
import { useI18n } from "@spherse/i18n/react";
import { SandboxedHtmlFrame } from "../../components/SandboxedHtmlFrame";
import { useProjectCtx } from "../../context/project-context";
import { useProjectRpc, useResourceClient } from "../../lib/use-connection";
import { useWelcomePage } from "../../queries/welcome-page";
import { useBusSubscription } from "../../hooks/useBusSubscription";
import { useFadeReveal } from "../../hooks/use-fade-reveal";
import { cn } from "../../lib/utils";
import { usePreviewTicketStatus } from "../../stores/preview-ticket-store";

const HTML_EXTENSIONS = new Set(["html", "htm"]);

function getFileExtension(filePath: string): string {
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  return ext;
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/");
}

export function WelcomePage({
  fallback,
}: {
  fallback: React.ReactNode;
}) {
  const { t } = useI18n();
  const { projectId } = useProjectCtx();
  const rpc = useProjectRpc(projectId);
  const resources = useResourceClient(projectId);
  const { readyEpoch } = usePreviewTicketStatus(projectId);
  void readyEpoch;
  const { data, isError } = useWelcomePage(projectId, rpc, resources);
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const path = isError ? null : data?.path;
  const imageReveal = useFadeReveal(`${projectId}:${path ?? ""}:${reloadKey}:${readyEpoch}`);

  const pathRef = useRef(path);
  useEffect(() => {
    pathRef.current = path;
  }, [path]);

  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useBusSubscription(projectId, "fs-watch", (_type, payload) => {
    const current = pathRef.current;
    if (!current) return;
    const changedPath = normalizePath((payload as { path?: string } | null)?.path ?? "");
    if (changedPath !== normalizePath(current)) return;
    if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    reloadTimerRef.current = setTimeout(() => {
      setLoadError(false);
      setReloadKey((k) => k + 1);
    }, 300);
  });

  useEffect(() => {
    return () => {
      if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    };
  }, []);

  if (path === undefined) return null;
  if (path === null) return <>{fallback}</>;

  if (loadError) {
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground">
        <p>{t("welcome-page.loadFailed")}</p>
      </div>
    );
  }

  const ext = getFileExtension(path);
  const isHtml = HTML_EXTENSIONS.has(ext);

  if (isHtml) {
    return (
      <SandboxedHtmlFrame
        projectId={projectId}
        filePath={path}
        container="home"
        reloadKey={reloadKey}
        className="flex-1 w-full border-0"
        title={t("welcome-page.title")}
        onError={() => setLoadError(true)}
      />
    );
  }

  const previewUrl = resources.getPreviewUrl(path);
  if (!previewUrl) return null;

  return (
    <div className="flex h-full items-center justify-center p-8">
      <img
        key={`${path}-${reloadKey}-${readyEpoch}`}
        src={previewUrl}
        alt={t("welcome-page.title")}
        className={cn("max-h-full max-w-full object-contain", imageReveal.className)}
        onLoad={imageReveal.onLoad}
        onAnimationStart={imageReveal.onAnimationStart}
        onAnimationEnd={imageReveal.onAnimationEnd}
        onError={() => {
          imageReveal.onError();
          setLoadError(true);
        }}
      />
    </div>
  );
}
