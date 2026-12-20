import { describe, expect, it } from "vitest";
import {
  normalizeFloatingPanelPath,
  normalizeSidePanelPath,
  normalizeWelcomePagePath,
} from "./project-page-paths";

describe("normalizeWelcomePagePath", () => {
  it("normalizes separators and redundant dot segments", () => {
    expect(normalizeWelcomePagePath(".\\welcome\\index.html")).toBe("welcome/index.html");
    expect(normalizeWelcomePagePath("././welcome/./index.html")).toBe("welcome/index.html");
    expect(normalizeWelcomePagePath(".//abs.html")).toBe("abs.html");
  });

  it("accepts html and image extensions", () => {
    expect(normalizeWelcomePagePath("a.html")).toBe("a.html");
    expect(normalizeWelcomePagePath("b.PNG")).toBe("b.PNG");
    expect(normalizeWelcomePagePath("c.svg")).toBe("c.svg");
  });

  it("rejects absolute, drive-prefixed, traversal, meta-dir and unknown extensions", () => {
    for (const invalid of [
      "",
      ".",
      "./",
      "/abs.html",
      "//host/share/a.html",
      "\\\\host\\share\\a.html",
      "C:/a.html",
      "C:\\a.html",
      "C:a.html",
      "./C:/a.html",
      "./C:a.html",
      "../x.html",
      ".spherse/a.html",
      ".SPHERSE/a.html",
      ".//.spherse/a.html",
      "././.spherse/a.html",
      ".html",
      "html",
      "panel/index.html/",
      "index.html\\",
      "readme.md",
      "noext",
    ]) {
      expect(normalizeWelcomePagePath(invalid)).toBeNull();
    }
  });
});

describe("normalizeSidePanelPath", () => {
  it("accepts html and htm only", () => {
    expect(normalizeSidePanelPath("panel/index.htm")).toBe("panel/index.htm");
    expect(normalizeSidePanelPath("poster.png")).toBeNull();
    expect(normalizeSidePanelPath("page.md")).toBeNull();
  });

  it("shares the same path rules as the welcome page validator", () => {
    for (const invalid of [
      "",
      ".",
      "/abs.html",
      "//host/share/panel.html",
      "C:/panel.html",
      "./C:panel.html",
      "../x.html",
      ".spherse/a.html",
      ".SPHERSE/a.html",
      ".//.spherse/a.html",
      "././.spherse/a.html",
    ]) {
      expect(normalizeSidePanelPath(invalid)).toBeNull();
    }
  });
});

describe("normalizeFloatingPanelPath", () => {
  it("accepts html/htm user paths and rejects images or meta paths", () => {
    expect(normalizeFloatingPanelPath("./widgets/clock.html")).toBe("widgets/clock.html");
    expect(normalizeFloatingPanelPath("widgets/hud.htm")).toBe("widgets/hud.htm");
    expect(normalizeFloatingPanelPath("poster.png")).toBeNull();
    expect(normalizeFloatingPanelPath(".spherse/hud.html")).toBeNull();
    expect(normalizeFloatingPanelPath("../hud.html")).toBeNull();
  });
});
