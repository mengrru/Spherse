import { DebugTools } from "../debug-tools";
import { WebDisconnectButton } from "../web-disconnect";
import { ProjectSwitcher } from "./ProjectSwitcher";
import { Button } from "../../components/ui/button";
import { PanelLeftCloseIcon, PinIcon, SettingsIcon } from "lucide-react";
import { useAppUiStore } from "../../stores/app-ui-store";
import { useFeature } from "../../lib/use-feature";
import { useI18n } from "@spherse/i18n/react";

export interface PinToggle {
  pinned: boolean;
  onToggle: () => void;
}

export function ProjectPanelFooter({ pinToggle }: { pinToggle?: PinToggle }) {
  const { t } = useI18n();
  const settingsEnabled = useFeature("settings");
  const openSettings = useAppUiStore((s) => s.openSettings);

  return (
    <div
      data-project-panel-footer
      className="flex shrink-0 items-center gap-1 border-t border-sidebar-border p-2"
    >
      <ProjectSwitcher />
      <DebugTools />
      <WebDisconnectButton variant="icon" />
      {pinToggle && (
        <Button
          variant="ghost"
          size="icon-lg"
          onClick={pinToggle.onToggle}
          title={
            pinToggle.pinned
              ? t("project-panel.autoCollapseSidePanelTooltip")
              : t("project-panel.pinSidePanelTooltip")
          }
          aria-pressed={pinToggle.pinned}
        >
          {pinToggle.pinned ? <PanelLeftCloseIcon /> : <PinIcon />}
        </Button>
      )}
      {settingsEnabled && (
        <Button
          variant="ghost"
          size="icon-lg"
          onClick={() => openSettings()}
          title={t("project-panel.settingsTooltip")}
        >
          <SettingsIcon />
        </Button>
      )}
    </div>
  );
}
