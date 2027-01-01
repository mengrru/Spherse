import { describe, expect, it } from "vitest";
import { normalizeAiDeniedPath } from "./useAiReadDenylist";

describe("normalizeAiDeniedPath", () => {
  it("normalizes valid relative paths", () => {
    expect(normalizeAiDeniedPath(" secrets\\key.md ")).toBe("secrets/key.md");
    expect(normalizeAiDeniedPath("./notes/private.md")).toBe("notes/private.md");
    expect(normalizeAiDeniedPath("CHANGELOG.md")).toBe("CHANGELOG.md");
  });

  it("rejects empty input", () => {
    expect(normalizeAiDeniedPath("")).toBeNull();
    expect(normalizeAiDeniedPath("   ")).toBeNull();
  });

  it("rejects dot-only input", () => {
    expect(normalizeAiDeniedPath(".")).toBeNull();
  });

  it("rejects paths with parent traversal", () => {
    expect(normalizeAiDeniedPath("../secret.md")).toBeNull();
    expect(normalizeAiDeniedPath("foo/../bar")).toBeNull();
  });

  it("rejects absolute paths", () => {
    expect(normalizeAiDeniedPath("/secret.md")).toBeNull();
  });

  it("rejects reserved paths including case, multi-dot-slash, drive, and NTFS variants", () => {
    expect(normalizeAiDeniedPath("AGENTS.md")).toBeNull();
    expect(normalizeAiDeniedPath("agents.md")).toBeNull();
    expect(normalizeAiDeniedPath("././AGENTS.md")).toBeNull();
    expect(normalizeAiDeniedPath("AGENTS.md.")).toBeNull();
    expect(normalizeAiDeniedPath(".spherse")).toBeNull();
    expect(normalizeAiDeniedPath(".Spherse/project.yaml")).toBeNull();
    expect(normalizeAiDeniedPath("././.spherse/project.yaml")).toBeNull();
    expect(normalizeAiDeniedPath(".spherse./project.yaml")).toBeNull();
    expect(normalizeAiDeniedPath(".spherse::$DATA/project.yaml")).toBeNull();
    expect(normalizeAiDeniedPath("C:/secret.md")).toBeNull();
  });

  it("collapses multiple slashes and trims trailing slashes", () => {
    expect(normalizeAiDeniedPath("secrets///key.md")).toBe("secrets/key.md");
    expect(normalizeAiDeniedPath("secrets/")).toBe("secrets");
  });
});
