import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { DownloadIcon, LoaderCircleIcon } from "lucide-react";
import { useI18n } from "@spherse/i18n/react";
import { RpcErrorCode, type ProjectMarketplaceInstallResponse } from "@spherse/contracts";
import { toast } from "sonner";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { useHostBridge } from "../../context/host-bridge-context";
import { isRpcError } from "../../lib/rpc/errors";
import type { GlobalRpcClient } from "../../lib/rpc/typed";
import { useAppStore } from "../../stores/app-store";
import {
  invalidateMarketplaceProjectQueries,
  useMarketplaceProjects,
} from "../../queries/marketplace-projects";
import { buildProjectRoute } from "../project-panel/use-project-actions";
import { deriveCategories, filterByCategory } from "../../lib/categories";

type CardStatus = "idle" | "downloading" | "error";

export function ProjectMarketDialog({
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
  const openProjectAtPath = useAppStore((s) => s.openProjectAtPath);
  const marketQuery = useMarketplaceProjects(rpc, open);
  const [statuses, setStatuses] = useState<Record<string, CardStatus>>({});
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const openRef = useRef(open);
  const openSessionRef = useRef(0);
  const inFlightRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);

  useEffect(() => {
    openRef.current = open;
    openSessionRef.current += 1;
    if (open) {
      setStatuses((prev) => {
        const next: Record<string, CardStatus> = {};
        for (const [name, status] of Object.entries(prev)) {
          if (status === "downloading") next[name] = status;
        }
        return next;
      });
      setSelectedCategory(null);
      void invalidateMarketplaceProjectQueries();
    }
  }, [open]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const entries = useMemo(() => marketQuery.data?.projects ?? [], [marketQuery.data]);
  const categories = useMemo(() => deriveCategories(entries), [entries]);
  const visible = useMemo(
    () => filterByCategory(entries, selectedCategory),
    [entries, selectedCategory],
  );
  const isOneClickMode = Boolean(bridge.browserProject);
  const anyDownloading = Object.values(statuses).some((status) => status === "downloading");

  const setStatus = (name: string, status: CardStatus) => {
    if (!mountedRef.current) return;
    setStatuses((prev) => ({ ...prev, [name]: status }));
  };

  const canNavigateForSession = (session: number): boolean =>
    mountedRef.current && openRef.current && openSessionRef.current === session;

  const handleDownload = async (name: string, version: string) => {
    if (inFlightRef.current.has(name)) return;
    if (isOneClickMode && inFlightRef.current.size > 0) return;
    const session = openSessionRef.current;
    let destDir: string | undefined;
    if (!isOneClickMode) {
      const selected = (await bridge.desktopProject?.selectDirectory()) ?? null;
      if (!selected) return;
      destDir = selected;
    }
    inFlightRef.current.add(name);
    setStatus(name, "downloading");
    let result: ProjectMarketplaceInstallResponse;
    try {
      result = await rpc.call(
        "marketplace.installProject",
        destDir !== undefined ? { name, version, destDir } : { name, version },
      );
    } catch (err) {
      inFlightRef.current.delete(name);
      if (isRpcError(err, RpcErrorCode.AppInvalidState)) {
        toast.error(t("project-market.manifestChanged"));
        await invalidateMarketplaceProjectQueries();
        setStatus(name, "idle");
        return;
      }
      setStatus(name, "error");
      toast.error(
        t("project-market.downloadFailed", { name, message: (err as Error).message ?? "" }),
      );
      return;
    }
    try {
      if (result.projectId) {
        await useAppStore.getState().refreshProjects(bridge);
        const installed = useAppStore.getState().projects.get(result.projectId);
        if (!installed) {
          toast.error(t("project-market.openFailed", { name }));
          return;
        }
        if (!canNavigateForSession(session)) return;
        await useAppStore.getState().setActiveProject(bridge, result.projectId);
        if (!canNavigateForSession(session)) return;
        onOpenChange(false);
        navigate(buildProjectRoute(result.projectId, installed.lastRoute));
      } else {
        const projectId = await openProjectAtPath(bridge, result.projectRoot);
        if (projectId) {
          if (!canNavigateForSession(session)) return;
          const project = useAppStore.getState().projects.get(projectId);
          onOpenChange(false);
          navigate(buildProjectRoute(projectId, project?.lastRoute));
        } else {
          toast.error(t("project-market.openFailed", { name }));
        }
      }
    } catch (err) {
      console.error("[project-market] failed to open installed project:", err);
      toast.error(t("project-market.openFailed", { name }));
    } finally {
      inFlightRef.current.delete(name);
      setStatus(name, "idle");
    }
  };

  const renderBody = () => {
    if (marketQuery.isPending) {
      return <p className="py-10 text-center text-muted-foreground">{t("project-market.loading")}</p>;
    }
    if (marketQuery.isError) {
      return (
        <div className="flex flex-col items-center gap-3 py-10">
          <p className="text-muted-foreground">{t("project-market.loadFailed")}</p>
          <Button variant="outline" size="sm" onClick={() => marketQuery.refetch()}>
            {t("project-market.retry")}
          </Button>
        </div>
      );
    }
    if (entries.length === 0) {
      return <p className="py-10 text-center text-muted-foreground">{t("project-market.empty")}</p>;
    }
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {visible.map((entry) => {
          const status = statuses[entry.name] ?? "idle";
          const busy = status === "downloading";
          return (
            <div
              key={entry.name}
              className="flex flex-col gap-2 rounded-lg border border-border p-3"
              data-market-project={entry.name}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate text-xs font-medium">{entry.name}</span>
                <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                  v{entry.version}
                </span>
              </div>
              <p className="line-clamp-3 flex-1 text-muted-foreground">{entry.description}</p>
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate rounded-full bg-muted px-2 py-0.5 text-3xs text-muted-foreground">
                    {entry.category}
                  </span>
                  <span className="shrink-0 text-3xs text-muted-foreground">
                    {t("project-market.updatedAt", {
                      date: new Date(entry.updatedAt).toLocaleDateString(),
                    })}
                  </span>
                </div>
                <Button
                  size="sm"
                  variant={status === "error" ? "destructive" : "outline"}
                  disabled={busy || (isOneClickMode && anyDownloading)}
                  onClick={() => handleDownload(entry.name, entry.version)}
                >
                  {busy ? <LoaderCircleIcon className="animate-spin" /> : <DownloadIcon />}
                  {busy ? t("project-market.downloading") : t("project-market.download")}
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("project-market.title")}</DialogTitle>
        </DialogHeader>
        {entries.length > 0 && (
          <div className="flex gap-1.5 overflow-x-auto pb-1" data-market-categories>
            <button
              type="button"
              onClick={() => setSelectedCategory(null)}
              className={
                selectedCategory === null
                  ? "shrink-0 rounded-full border border-primary bg-primary px-2.5 py-0.5 text-xs text-primary-foreground"
                  : "shrink-0 rounded-full border border-border bg-muted px-2.5 py-0.5 text-xs text-muted-foreground hover:bg-accent"
              }
            >
              {t("project-market.categoryAll")}
            </button>
            {categories.map((category) => (
              <button
                key={category}
                type="button"
                onClick={() => setSelectedCategory(category)}
                className={
                  selectedCategory === category
                    ? "shrink-0 rounded-full border border-primary bg-primary px-2.5 py-0.5 text-xs text-primary-foreground"
                    : "shrink-0 rounded-full border border-border bg-muted px-2.5 py-0.5 text-xs text-muted-foreground hover:bg-accent"
                }
              >
                {category}
              </button>
            ))}
          </div>
        )}
        <div className="max-h-[60vh] overflow-y-auto">{renderBody()}</div>
        <p className="text-3xs text-muted-foreground">{t("project-market.footerNote")}</p>
      </DialogContent>
    </Dialog>
  );
}
