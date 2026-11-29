import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const currentDir = dirname(fileURLToPath(import.meta.url));

describe("ProjectPanelFooter structure", () => {
  it("is a fully autonomous feature part — reads stores and hooks internally", () => {
    const source = readFileSync(join(currentDir, "ProjectPanelFooter.tsx"), "utf8");

    expect(source).toContain("useAppUiStore");
  });

  it("renders the pin toggle only when pinToggle prop is provided", () => {
    const source = readFileSync(join(currentDir, "ProjectPanelFooter.tsx"), "utf8");

    expect(source).toContain("pinToggle?: PinToggle");
    expect(source).toContain("pinToggle && (");
  });

  it("gates the settings button behind its feature flag", () => {
    const source = readFileSync(join(currentDir, "ProjectPanelFooter.tsx"), "utf8");

    expect(source).toContain('useFeature("settings")');
    expect(source).toContain("settingsEnabled && (");
  });

  it("does not own side-panel sliding logic", () => {
    const source = readFileSync(join(currentDir, "ProjectPanelFooter.tsx"), "utf8");

    expect(source).not.toContain("useSidePanel");
    expect(source).not.toContain("useSidePanelStore");
    expect(source).not.toContain("-translate-x");
  });
});
