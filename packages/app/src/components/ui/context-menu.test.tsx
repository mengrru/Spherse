import { describe, expect, it } from "vitest";
import { renderWithProviders } from "../../test/render";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "./context-menu";

describe("ContextMenu", () => {
  it("applies Base UI popup-open and disabled classes on sub-trigger and merges sub-content className", () => {
    renderWithProviders(
      <ContextMenu defaultOpen>
        <ContextMenuTrigger>Target</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuSub defaultOpen>
            <ContextMenuSubTrigger>More</ContextMenuSubTrigger>
            <ContextMenuSubContent className="custom-sub-class">
              <ContextMenuItem>Child</ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
        </ContextMenuContent>
      </ContextMenu>,
    );

    const subTrigger = document.querySelector<HTMLElement>('[data-slot="context-menu-sub-trigger"]');
    const subContent = document.querySelector<HTMLElement>('[data-slot="context-menu-sub-content"]');

    expect(subTrigger).toHaveClass(
      "data-popup-open:bg-accent",
      "data-popup-open:text-accent-foreground",
      "data-disabled:pointer-events-none",
      "data-disabled:opacity-50",
    );
    expect(subContent).toHaveClass("shadow-lg", "custom-sub-class");
  });
});
