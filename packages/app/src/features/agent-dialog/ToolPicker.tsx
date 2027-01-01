import { useState } from "react";
import { ChevronDownIcon, AlertTriangleIcon } from "lucide-react";
import { useI18n } from "@spherse/i18n/react";
import { TOOL_GROUPS, type ToolGroup } from "./tool-registry";
import { useFeature } from "../../lib/use-feature";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { HintLabel } from "./HintLabel";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "../../components/ui/collapsible";

function GroupButton({
  group,
  enabledCount,
  onToggleGroup,
}: {
  group: ToolGroup;
  enabledCount: number;
  onToggleGroup: (ids: string[]) => void;
}) {
  const { t } = useI18n();
  const total = group.toolIds.length;
  const allSelected = total > 0 && enabledCount === total;
  const partialSelected = enabledCount > 0 && enabledCount < total;

  const button = (
    <Button
      type="button"
      variant={allSelected ? "default" : "outline"}
      size="sm"
      aria-pressed={allSelected ? true : partialSelected ? "mixed" : false}
      className={partialSelected ? "border-primary/50 bg-primary/10 text-foreground" : undefined}
      onClick={() => onToggleGroup(group.toolIds)}
    >
      {t(group.label)}
      {partialSelected ? (
        <span className="ms-1 text-2xs text-muted-foreground">
          {enabledCount}/{total}
        </span>
      ) : null}
    </Button>
  );

  if (!group.hint && !partialSelected) return button;

  const hintText = [
    group.hint ? t(group.hint) : "",
    partialSelected ? t("tool.partial_hint", { enabled: enabledCount, total }) : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent side="bottom">{hintText}</TooltipContent>
    </Tooltip>
  );
}

export function ToolPicker({
  selectedTools,
  onToggleGroup,
}: {
  selectedTools: string[];
  onToggleGroup: (groupToolIds: string[]) => void;
}) {
  const { t } = useI18n();
  const runCommandEnabled = useFeature("agent-tool-run-command");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const visibleGroups = runCommandEnabled
    ? TOOL_GROUPS
    : TOOL_GROUPS.filter((g) => !g.toolIds.includes("run_command"));
  const normalGroups = visibleGroups.filter((g) => !g.advanced);
  const advancedGroups = visibleGroups.filter((g) => g.advanced);
  const anyAdvancedSelected = advancedGroups.some((g) =>
    g.toolIds.some((id) => selectedTools.includes(id)),
  );

  const countEnabled = (group: ToolGroup) =>
    group.toolIds.filter((id) => selectedTools.includes(id)).length;

  return (
    <Field>
      <HintLabel hint={t("agent-dialog.toolsHint")}>{t("agent-dialog.toolsLabel")}</HintLabel>
      <div className="flex flex-wrap gap-1.5">
        {normalGroups.map((group) => (
          <GroupButton
            key={group.label}
            group={group}
            enabledCount={countEnabled(group)}
            onToggleGroup={onToggleGroup}
          />
        ))}
      </div>
      {advancedGroups.length > 0 ? (
        <Collapsible open={advancedOpen || anyAdvancedSelected} onOpenChange={setAdvancedOpen} className="mt-2">
          <CollapsibleTrigger
            render={
              <Button type="button" variant="ghost" size="sm" className="text-muted-foreground">
                <AlertTriangleIcon className="size-3.5 text-warning" />
                {t("tool.advanced_section")}
                <ChevronDownIcon className="size-3.5 transition-transform data-[panel-open]:rotate-180" />
              </Button>
            }
          />
          <CollapsibleContent className="flex flex-wrap gap-1.5 pt-1.5">
            {advancedGroups.map((group) => (
              <GroupButton
                key={group.label}
                group={group}
                enabledCount={countEnabled(group)}
                onToggleGroup={onToggleGroup}
              />
            ))}
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </Field>
  );
}
