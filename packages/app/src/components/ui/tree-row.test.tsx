import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TreeRow } from "./tree-row";

describe("TreeRow", () => {
  it("applies rem-based inline-start indentation proportional to depth", () => {
    const { rerender } = render(<TreeRow depth={0}>root.md</TreeRow>);
    expect(screen.getByRole("button", { name: "root.md" })).toHaveStyle({
      paddingInlineStart: "0.5rem",
    });

    rerender(<TreeRow depth={2}>nested.md</TreeRow>);
    expect(screen.getByRole("button", { name: "nested.md" })).toHaveStyle({
      paddingInlineStart: "2.5rem",
    });
  });
});
