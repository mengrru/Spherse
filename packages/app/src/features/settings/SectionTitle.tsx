import type { ComponentPropsWithoutRef, ElementType } from "react";
import { cn } from "../../lib/utils";

type SectionTitleProps<T extends ElementType = "div"> = {
  as?: T;
} & Omit<ComponentPropsWithoutRef<T>, "as">;

export function SectionTitle<T extends ElementType = "div">({
  as,
  className,
  ...props
}: SectionTitleProps<T>) {
  const Component = (as ?? "div") as ElementType;
  return (
    <Component
      className={cn("text-xs font-medium leading-none", className)}
      {...props}
    />
  );
}
