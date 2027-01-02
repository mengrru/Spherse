import { useI18n } from "@spherse/i18n/react";
import type { CloudSpaceSummary } from "@spherse/contracts";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { formatSyncBytes } from "./utils";

interface CloudSyncUnboundPanelProps {
  unboundSpaces: readonly CloudSpaceSummary[];
  busy: boolean;
  enabling: boolean;
  binding: boolean;
  onEnableNew: () => void;
  onBindExisting: (spaceId: string) => void;
}

export function CloudSyncUnboundPanel({
  unboundSpaces,
  busy,
  enabling,
  binding,
  onEnableNew,
  onBindExisting,
}: CloudSyncUnboundPanelProps) {
  const { t } = useI18n();

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 rounded-md border border-border p-3">
        <Badge variant="outline">{t("cloud-sync.status.unbound")}</Badge>
        <Button type="button" size="sm" disabled={busy} onClick={onEnableNew}>
          {enabling ? t("cloud-sync.enabling") : t("cloud-sync.enableNew")}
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
                  disabled={busy}
                  onClick={() => onBindExisting(space.id)}
                >
                  {binding ? t("cloud-sync.binding") : t("cloud-sync.bind")}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
