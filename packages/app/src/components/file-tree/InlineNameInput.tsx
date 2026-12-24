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
  const skipBlurRef = useRef(true);
  const userEditedRef = useRef(false);
  const composingRef = useRef(false);

  useEffect(() => {
    skipBlurRef.current = true;
    const initialInput = inputRef.current;
    if (initialInput && !userEditedRef.current) {
      initialInput.focus();
      initialInput.select();
    }
    let innerFrameId: number | null = null;
    const outerFrameId = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) {
        skipBlurRef.current = false;
        return;
      }
      if (!userEditedRef.current) {
        input.focus();
        input.select();
      }
      innerFrameId = requestAnimationFrame(() => {
        skipBlurRef.current = false;
      });
    });
    return () => {
      cancelAnimationFrame(outerFrameId);
      if (innerFrameId !== null) cancelAnimationFrame(innerFrameId);
      skipBlurRef.current = false;
    };
  }, []);

  return (
    <div style={{ paddingInlineStart: paddingInlineStart ?? `${depth + 1.5}rem` }}>
      <Input
        ref={inputRef}
        defaultValue={defaultValue}
        className="h-6 text-xs"
        autoFocus
        onChange={() => {
          userEditedRef.current = true;
        }}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || composingRef.current) return;
          if (e.key === "Enter") {
            e.preventDefault();
            const value = e.currentTarget.value.trim();
            if (value && !INVALID_NAME_RE.test(value)) {
              onSubmit(value);
            }
          }
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
        onBlur={() => {
          if (skipBlurRef.current) return;
          onCancel();
        }}
      />
    </div>
  );
}
