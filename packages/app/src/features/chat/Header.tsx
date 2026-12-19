import type { MouseEvent } from "react";
import type { AgentSummary } from "../../lib/types";
import { Button } from "../../components/ui/button";
import { XIcon } from "lucide-react";
import { useI18n } from "@spherse/i18n/react";
import { cn } from "../../lib/utils";
import { fileDisplayName } from "../../lib/file-name";

const INTERACTIVE_SELECTOR = "button, a, input, textarea, select, [role='button']";

interface HeaderProps {
  agent: AgentSummary;
  quickLinks?: string[];
  activeQuickLink?: string | null;
  onQuickLink?: (path: string) => void;
  onFloat?: () => void;
  onClose?: () => void;
}

export function Header({ agent, quickLinks, activeQuickLink, onQuickLink, onFloat, onClose }: HeaderProps) {
  const { t } = useI18n();
  const links = quickLinks?.filter((p, i, arr) => arr.indexOf(p) === i) ?? [];

  const handleDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!onFloat) return;
    const target = event.target;
    const targetEl =
      target instanceof Element
        ? target
        : target instanceof Node
          ? target.parentElement
          : null;
    if (!targetEl) return;
    const interactive = targetEl.closest(INTERACTIVE_SELECTOR);
    if (interactive && event.currentTarget.contains(interactive)) return;
    onFloat();
  };

  return (
    <div
      className={cn(
        "flex items-center gap-2 border-b border-border bg-background px-3 py-2 @[560px]/chat:px-4",
        onFloat && "select-none",
      )}
      data-chat-header
      onDoubleClick={onFloat ? handleDoubleClick : undefined}
    >
      <span className={cn("min-w-0 truncate font-semibold text-base", links.length > 0 && "max-w-[50%] shrink-0")}>
        {agent.name}
      </span>
      {links.length > 0 && (
        <div
          className="ms-1 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto animate-[sp-fade-in_130ms_ease-out_both] motion-reduce:animate-none"
          data-chat-quick-links
        >
          {links.map((path) => {
            const active = path === activeQuickLink;
            return (
              <Button
                key={path}
                variant={active ? "secondary" : "ghost"}
                size="sm"
                className={cn(
                  "h-6 shrink-0 px-2 text-2xs",
                  active && "hover:bg-input",
                )}
                onClick={() => onQuickLink?.(path)}
                title={path}
              >
                {fileDisplayName(path)}
              </Button>
            );
          })}
        </div>
      )}
      {onClose && (
        <Button
          variant="ghost"
          size="icon-sm"
          className={cn("shrink-0", links.length === 0 && "ms-auto")}
          onClick={onClose}
          title={t("chat.close")}
          aria-label={t("chat.close")}
        >
          <XIcon className="size-3.5" />
        </Button>
      )}
    </div>
  );
}
