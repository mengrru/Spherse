import { FieldTitle } from "../../components/ui/field";
import { InfoTooltip } from "../../components/InfoTooltip";

export function HintLabel({
  children,
  hint,
}: {
  children: React.ReactNode;
  hint: string;
}) {
  return (
    <FieldTitle>
      {children}
      <InfoTooltip label={hint}>{hint}</InfoTooltip>
    </FieldTitle>
  );
}
