import { Button } from "../../components/ui/button";
import { FieldGroup } from "../../components/ui/field";
import { SectionTitle } from "./SectionTitle";
import { useHostBridge } from "../../context/host-bridge-context";
import { useQuickStartProject } from "../../hooks/use-quick-start-project";
import { useAppUiStore } from "../../stores/app-ui-store";
import { useI18n } from "@spherse/i18n/react";
import { DOCS_URL } from "../../lib/urls";

export function HelpPanel() {
  const { t } = useI18n();
  const bridge = useHostBridge();
  const setSettingsModalOpen = useAppUiStore((s) => s.setSettingsModalOpen);
  const { available: showQuickStart, creating, createQuickStart } = useQuickStartProject({
    onBeforeNavigate: () => setSettingsModalOpen(false),
  });

  return (
    <FieldGroup className="gap-5">
      <div className="flex flex-col items-start gap-2">
        <SectionTitle>{t("settings.help.title")}</SectionTitle>
        <p className="text-xs text-muted-foreground">{t("settings.help.description")}</p>
        <Button
          type="button"
          variant="outline"
          className="mt-1"
          onClick={() => void bridge.openExternal(DOCS_URL)}
        >
          {t("settings.help.openDocs")}
        </Button>
      </div>

      {showQuickStart && (
        <div className="flex flex-col items-start gap-2 border-t border-border pt-5">
          <SectionTitle>{t("settings.help.quickStartTitle")}</SectionTitle>
          <p className="text-xs text-muted-foreground">{t("settings.help.quickStartDescription")}</p>
          <Button
            type="button"
            variant="outline"
            className="mt-1"
            disabled={creating}
            onClick={() => void createQuickStart()}
          >
            {t("settings.help.createQuickStart")}
          </Button>
        </div>
      )}
    </FieldGroup>
  );
}
