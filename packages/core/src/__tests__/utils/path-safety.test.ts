import { describe, expect, it } from "vitest";
import { resolve } from "../../utils/paths.js";
import {
  assertInsideProject,
  isPathInside,
  resolveProjectPath,
  isProjectMetaPath,
  toProjectRelativePath,
} from "../../utils/path-safety.js";
import { AccessDeniedError } from "../../errors.js";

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

describe("toProjectRelativePath", () => {
  const root = "/tmp/spherse-project";

  it("returns project-relative POSIX paths unchanged", () => {
    expect(toProjectRelativePath(root, "notes/a.md")).toBe("notes/a.md");
    expect(toProjectRelativePath(root, ".spherse/agents/bot/mcp.json")).toBe(".spherse/agents/bot/mcp.json");
  });

  it("normalizes ./, ../ inside the root and trailing separators", () => {
    expect(toProjectRelativePath(root, "./notes/a.md")).toBe("notes/a.md");
    expect(toProjectRelativePath(root, "notes/../notes/a.md")).toBe("notes/a.md");
    expect(toProjectRelativePath(root, "notes///")).toBe("notes");
    expect(toProjectRelativePath(root, ".")).toBe("");
    expect(toProjectRelativePath(root, "./")).toBe("");
    expect(toProjectRelativePath(root, "")).toBe("");
  });

  it("folds an absolute path inside the root back to the project-relative form", () => {
    expect(toProjectRelativePath(root, `${root}/notes/a.md`)).toBe("notes/a.md");
    expect(toProjectRelativePath(root, `${root}/.spherse/agents/bot/mcp.json`)).toBe(
      ".spherse/agents/bot/mcp.json",
    );
    expect(toProjectRelativePath(root, `${root}/./notes/../notes/a.md`)).toBe("notes/a.md");
    expect(toProjectRelativePath(root, `${root}/notes/`)).toBe("notes");
    expect(toProjectRelativePath(root, root)).toBe("");
  });

  it("treats backslashes as separators on every platform", () => {
    expect(toProjectRelativePath(root, "notes\\a.md")).toBe("notes/a.md");
    expect(toProjectRelativePath(root, ".spherse\\agents\\bot\\mcp.json")).toBe(
      ".spherse/agents/bot/mcp.json",
    );
    expect(toProjectRelativePath(root, `${root}\\notes\\a.md`)).toBe("notes/a.md");
    expect(toProjectRelativePath(root, "notes\\..\\a.md")).toBe("a.md");
  });

  it("keeps the root itself untouched and only normalizes the input", () => {
    expect(toProjectRelativePath("C:\\proj", "notes\\a.md")).toBe("notes/a.md");
    expect(toProjectRelativePath(`${root}/`, "notes\\a.md")).toBe("notes/a.md");
  });

  it("rejects absolute paths outside the root with AccessDeniedError", () => {
    expect(() => toProjectRelativePath(root, "/etc/passwd")).toThrow(AccessDeniedError);
    expect(() => toProjectRelativePath(root, "/tmp/spherse-project-bak/a.md")).toThrow(
      "Path traversal denied: /tmp/spherse-project-bak/a.md",
    );
    expect(() => toProjectRelativePath(root, `${root}/../a.md`)).toThrow(AccessDeniedError);
    expect(() => toProjectRelativePath(root, "\\etc\\passwd")).toThrow(AccessDeniedError);
  });

  it("rejects relative paths that escape the root with AccessDeniedError", () => {
    expect(() => toProjectRelativePath(root, "../a.md")).toThrow(AccessDeniedError);
    expect(() => toProjectRelativePath(root, "notes/../../a.md")).toThrow(AccessDeniedError);
    expect(() => toProjectRelativePath(root, "..\\a.md")).toThrow(AccessDeniedError);
    expect(() => toProjectRelativePath(root, "notes\\..\\..\\a.md")).toThrow(AccessDeniedError);
  });

  it("rejects drive-absolute paths because the POSIX shared layer cannot place them in the project", () => {
    expect(() => toProjectRelativePath(root, "C:\\Users\\me\\a.md")).toThrow(AccessDeniedError);
    expect(() => toProjectRelativePath(root, "C:/Users/me/a.md")).toThrow(AccessDeniedError);
    expect(() => toProjectRelativePath(root, "./C:/Users/me/a.md")).toThrow(AccessDeniedError);
  });

  it("throws for non-string input like the POSIX primitives do", () => {
    expect(() => toProjectRelativePath(root, undefined as unknown as string)).toThrow(TypeError);
    expect(() => toProjectRelativePath(root, 42 as unknown as string)).toThrow(TypeError);
  });
});

describe("resolveProjectPath uses the same canonical form", () => {
  const root = "/tmp/spherse-project";

  it("gives absolute and relative spellings of one file the same result", () => {
    expect(resolveProjectPath(root, `${root}/notes/a.md`)).toBe(resolveProjectPath(root, "notes/a.md"));
    expect(resolveProjectPath(root, `${root}/./notes/../notes/a.md`)).toBe(
      resolveProjectPath(root, "notes/a.md"),
    );
  });

  it("normalizes backslash separators in the input", () => {
    expect(resolveProjectPath(root, "notes\\a.md")).toBe(`${root}/notes/a.md`);
    expect(resolveProjectPath(root, `${root}\\notes\\a.md`)).toBe(`${root}/notes/a.md`);
  });

  it("is the absolute form of toProjectRelativePath", () => {
    for (const input of ["notes/a.md", `${root}/notes/a.md`, "notes\\a.md", "./notes/../notes/a.md", "notes/"]) {
      expect(resolveProjectPath(root, input)).toBe(resolve(root, toProjectRelativePath(root, input)));
    }
  });

  it("still rejects paths outside the root, including backslash traversal", () => {
    expect(() => resolveProjectPath(root, "/etc/passwd")).toThrow(AccessDeniedError);
    expect(() => resolveProjectPath(root, "..\\a.md")).toThrow(AccessDeniedError);
    expect(() => resolveProjectPath(root, "C:\\Users\\me\\a.md")).toThrow(AccessDeniedError);
  });
});
