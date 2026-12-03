import { describe, expect, it } from "vitest";
import {
  assertInsideProject,
  isPathInside,
  resolveProjectPath,
  isProjectMetaPath,
} from "../../utils/path-safety.js";

describe("path-safety", () => {
  it("allows the project root and descendants", () => {
    const root = "/tmp/spherse-project";

    expect(isPathInside(root, root)).toBe(true);
    expect(isPathInside(root, `${root}/notes/a.md`)).toBe(true);
  });

  it("rejects sibling paths that only share a string prefix", () => {
    const root = "/tmp/spherse-project";
    const sibling = "/tmp/spherse-project-bak/secret.md";

    expect(isPathInside(root, sibling)).toBe(false);
    expect(() => assertInsideProject(root, sibling, "secret.md")).toThrow(
      "Path traversal denied: secret.md",
    );
  });

  it("resolves relative paths and rejects traversal outside the project", () => {
    const root = "/tmp/spherse-project";

    expect(resolveProjectPath(root, "docs/guide.md")).toBe(
      `${root}/docs/guide.md`,
    );
    expect(() => resolveProjectPath(root, "../outside.md")).toThrow(
      "Path traversal denied: ../outside.md",
    );
  });

  it("strips trailing separators from resolved paths", () => {
    const root = "/tmp/spherse-project";
    expect(resolveProjectPath(root, "notes/")).toBe(`${root}/notes`);
    expect(resolveProjectPath(root, "docs///")).toBe(`${root}/docs`);
    expect(resolveProjectPath(root, "./")).toBe(root);
    expect(resolveProjectPath("/", "a/")).toBe("/a");
    expect(isPathInside(root, `${root}/notes/`)).toBe(true);
  });

  it("detects project meta paths with forward and backward slashes", () => {
    expect(isProjectMetaPath(".spherse")).toBe(true);
    expect(isProjectMetaPath(".spherse/project.yaml")).toBe(true);
    expect(isProjectMetaPath(".spherse\\project.yaml")).toBe(true);
    expect(isProjectMetaPath(".spherse/agents/abc")).toBe(true);
    expect(isProjectMetaPath("docs/notes.md")).toBe(false);
    expect(isProjectMetaPath(".spherse-copy")).toBe(false);
  });
});
