import { useId } from "react";
import { Field, FieldLabel } from "../../components/ui/field";
import { NativeSelect, NativeSelectOption } from "../../components/ui/native-select";
import { InfoTooltip } from "../../components/InfoTooltip";
import { useI18n } from "@spherse/i18n/react";
import { SectionTitle } from "./SectionTitle";
import type { ThinkingLevel } from "@spherse/core";

const THINKING_LEVELS: ThinkingLevel[] = ["off", "low", "medium", "high"];

export function ThinkingLevelField({
  value,
  onChange,
}: {
  value: ThinkingLevel | undefined;
  onChange: (level: ThinkingLevel) => void;
}) {
  const { t } = useI18n();
  const selectId = useId();
  return (
    <Field className="mt-3">
      <SectionTitle className="flex items-center gap-2">
        <FieldLabel htmlFor={selectId} className="text-sm leading-none">
          {t("settings.models.thinkingLevel")}
        </FieldLabel>
        <InfoTooltip label={t("settings.models.thinkingLevelHint")}>
          {t("settings.models.thinkingLevelHint")}
        </InfoTooltip>
      </SectionTitle>
      <NativeSelect
        id={selectId}
        className="w-full"
        value={value ?? "medium"}
        onChange={(e) => onChange(e.target.value as ThinkingLevel)}
      >
        {THINKING_LEVELS.map((level) => (
          <NativeSelectOption key={level} value={level}>
            {t(`settings.models.thinkingLevel.${level}`)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  );
}
