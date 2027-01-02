import { ExternalLinkIcon } from "lucide-react";
import { useI18n } from "@spherse/i18n/react";
import type {
  SyncConflictChoiceContract,
  SyncPendingConflictContract,
} from "@spherse/contracts";
import { Button } from "../../components/ui/button";

interface CloudSyncConflictListProps {
  conflicts: readonly SyncPendingConflictContract[];
  resolvingPath: string | null;
  onResolve: (canonicalPath: string, choice: SyncConflictChoiceContract) => void;
  onOpenFile: (path: string) => void;
}

export function CloudSyncConflictList({
  conflicts,
  resolvingPath,
  onResolve,
  onOpenFile,
}: CloudSyncConflictListProps) {
  const { t } = useI18n();
  if (conflicts.length === 0) return null;

  return (
    <section className="space-y-2 rounded-md border border-border bg-muted/40 p-3">
      <h3 className="text-xs font-medium text-foreground">
        {t("cloud-sync.conflicts.title", { count: conflicts.length })}
      </h3>
      <ul className="space-y-2">
        {conflicts.map((item) => {
          const busy = resolvingPath === item.canonicalPath;
          return (
            <li
              key={item.canonicalPath}
              className="flex flex-col gap-2 rounded-md border border-border bg-background p-2.5"
            >
              <div className="min-w-0 space-y-0.5">
                <p className="truncate text-xs font-medium text-foreground" title={item.canonicalPath}>
                  {item.canonicalPath}
                </p>
                <p className="truncate text-2xs text-muted-foreground" title={item.conflictPath}>
                  {item.conflictPath}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => onResolve(item.canonicalPath, "keep-remote")}
                >
                  {t("cloud-sync.conflicts.keepRemote")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => onResolve(item.canonicalPath, "keep-local")}
                >
                  {t("cloud-sync.conflicts.keepLocal")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => onOpenFile(item.conflictPath)}
                >
                  <ExternalLinkIcon className="me-1 size-3.5" />
                  {t("cloud-sync.conflicts.openFile")}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
