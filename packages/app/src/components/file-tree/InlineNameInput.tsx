import { useEffect, useRef } from "react";
import { Input } from "../../components/ui/input";
import { INVALID_NAME_RE } from "./tree-model";

export function InlineNameInput({
  depth,
  defaultValue,
  paddingInlineStart,
  onSubmit,
  onCancel,
}: {
  depth: number;
  defaultValue?: string;
  paddingInlineStart?: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <div style={{ paddingInlineStart: paddingInlineStart ?? `${depth + 1.5}rem` }}>
      <Input
        ref={inputRef}
        defaultValue={defaultValue}
        className="h-6 text-xs"
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            const value = e.currentTarget.value.trim();
            if (value && !INVALID_NAME_RE.test(value)) {
              onSubmit(value);
            }
          }
          if (e.key === "Escape") {
            onCancel();
          }
        }}
        onBlur={() => onCancel()}
      />
    </div>
  );
}
