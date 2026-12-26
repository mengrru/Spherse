import { createPortal } from "react-dom";

interface FloatingDragShieldProps {
  active: boolean;
  dataAttr?: string;
}

export function FloatingDragShield({
  active,
  dataAttr = "data-floating-drag-shield",
}: FloatingDragShieldProps) {
  if (!active) return null;
  const attr = { [dataAttr]: true };
  return createPortal(
    <div {...attr} className="fixed inset-0 z-[90] cursor-grabbing select-none" />,
    document.body,
  );
}
