import { Avatar, AvatarFallback } from "../../components/ui/avatar";
import { cn } from "../../lib/utils";

interface ProjectAvatarProps {
  name: string;
  active: boolean;
  size?: "sm" | "md";
  onClick?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  className?: string;
}

export function ProjectAvatar({
  name,
  active,
  size = "md",
  onClick,
  onContextMenu,
  className,
}: ProjectAvatarProps) {
  const letter = name.charAt(0).toUpperCase();

  return (
    <Avatar
      data-project-avatar
      data-active={active ? "" : undefined}
      title={name}
      onClick={onClick}
      onContextMenu={onContextMenu}
      className={cn(
        "shrink-0 select-none transition-all duration-150",
        size === "sm"
          ? "size-4 rounded-xs after:rounded-xs"
          : "size-9 cursor-pointer rounded-lg after:rounded-lg hover:opacity-90",
        active ? "opacity-100" : "opacity-30",
        className,
      )}
    >
      <AvatarFallback
        className={cn(
          "bg-background font-semibold text-foreground",
          size === "sm" ? "rounded-xs text-[0.625rem]" : "rounded-lg",
        )}
      >
        {letter}
      </AvatarFallback>
    </Avatar>
  );
}
