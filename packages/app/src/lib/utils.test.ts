import { describe, expect, it } from "vitest";
import { cn } from "./utils";

describe("cn typography token merging", () => {
  it("preserves custom text scale tokens alongside text color utilities", () => {
    expect(cn("text-3xs", "text-muted-foreground")).toBe("text-3xs text-muted-foreground");
    expect(cn("text-2xs", "text-muted-foreground")).toBe("text-2xs text-muted-foreground");
    expect(cn("text-foreground/80", "text-compact")).toBe("text-foreground/80 text-compact");
  });

  it("merges custom text scale tokens against built-in font-size utilities", () => {
    expect(cn("text-xs", "text-2xs")).toBe("text-2xs");
    expect(cn("text-3xs", "text-sm")).toBe("text-sm");
    expect(cn("text-compact", "text-base")).toBe("text-base");
  });
});
