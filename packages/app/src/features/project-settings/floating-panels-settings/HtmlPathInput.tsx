import { useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { Input } from "../../../components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover";
import { normalizeFloatingPanelPath } from "../../../lib/project-page-paths";

function fuzzyMatch(filePath: string, query: string): boolean {
  const lower = filePath.toLowerCase();
  const parts = query.toLowerCase().split(/\s+/).filter(Boolean);
  return parts.length === 0 || parts.every((seg) => lower.includes(seg));
}

interface HtmlPathInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  fileTree: readonly string[];
  excludePaths: ReadonlySet<string>;
  placeholder: string;
  disabled?: boolean;
  ariaLabel?: string;
}

export function HtmlPathInput({
  value,
  onChange,
  onSubmit,
  fileTree,
  excludePaths,
  placeholder,
  disabled,
  ariaLabel,
}: HtmlPathInputProps) {
  const [focused, setFocused] = useState(false);
  const popoverContentRef = useRef<HTMLDivElement | null>(null);

  const suggestions = useMemo(() => {
    if (!focused || disabled) return [];
    const htmlFiles: string[] = [];
    for (const rawPath of fileTree) {
      const normalized = normalizeFloatingPanelPath(rawPath);
      if (!normalized || excludePaths.has(normalized)) continue;
      if (!fuzzyMatch(normalized, value.trim())) continue;
      htmlFiles.push(normalized);
      if (htmlFiles.length >= 8) break;
    }
    return htmlFiles;
  }, [focused, disabled, fileTree, excludePaths, value]);

  const open = focused && suggestions.length > 0;

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      setFocused(false);
      onSubmit?.();
    } else if (e.key === "Escape") {
      setFocused(false);
    }
  };

  const handleBlur = (e: FocusEvent<HTMLInputElement>) => {
    const nextTarget = e.relatedTarget as Node | null;
    if (nextTarget && popoverContentRef.current?.contains(nextTarget)) return;
    setFocused(false);
  };

  return (
    <Popover open={open} onOpenChange={(next) => { if (!next) setFocused(false); }}>
      <PopoverTrigger nativeButton={false} render={<div />} onClick={(e) => e.preventDefault()}>
        <Input
          type="text"
          value={value}
          disabled={disabled}
          aria-label={ariaLabel}
          placeholder={placeholder}
          onFocus={() => setFocused(true)}
          onBlur={handleBlur}
          onChange={(e) => {
            onChange(e.target.value);
            setFocused(true);
          }}
          onKeyDown={handleKeyDown}
        />
      </PopoverTrigger>
      <PopoverContent
        initialFocus={false}
        align="start"
        side="bottom"
        sideOffset={2}
        className="gap-0 p-1"
        style={{ width: "var(--anchor-width, 240px)" }}
      >
        <div ref={popoverContentRef}>
          {suggestions.map((filePath) => (
            <button
              key={filePath}
              type="button"
              className="w-full rounded-sm px-2 py-1.5 text-start text-xs transition-colors hover:bg-accent hover:text-accent-foreground"
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange(filePath);
                setFocused(false);
              }}
            >
              {filePath}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
