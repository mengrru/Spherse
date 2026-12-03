import path from "node:path";
import { describe, expect, it } from "vitest";
import { isPathInside, resolveOsPath } from "../../node/os-path.js";
import { resolveProjectPath } from "../../utils/path-safety.js";
import { AccessDeniedError } from "../../errors.js";

const WIN_ROOT = "C:\\Users\\me\\proj";
const INSTALL_ROOT = "C:\\Program Files\\Spherse";

describe("os-path isPathInside with the win32 implementation", () => {
  it("resolves native win32 paths instead of treating backslashes as name characters", () => {
    expect(isPathInside(WIN_ROOT, "C:\\Users\\me\\proj\\index.html", path.win32)).toBe(true);
    expect(isPathInside(WIN_ROOT, WIN_ROOT, path.win32)).toBe(true);
    expect(isPathInside(`${WIN_ROOT}\\`, "C:\\Users\\me\\proj\\docs\\a.md\\", path.win32)).toBe(true);
  });

  it("is case-insensitive and accepts forward slashes like win32 itself", () => {
    expect(isPathInside(WIN_ROOT, "c:\\users\\ME\\proj\\index.html", path.win32)).toBe(true);
    expect(isPathInside("C:/Users/me/proj", "C:/Users/me/proj/docs/a.md", path.win32)).toBe(true);
  });

  it("hits the install-directory containment (the shape the unsafe-zone guard checks)", () => {
    expect(
      isPathInside(INSTALL_ROOT, "C:\\Program Files\\Spherse\\resources\\app.asar.unpacked\\proj", path.win32),
    ).toBe(true);
  });

  it("misses sibling directories that only share a string prefix", () => {
    expect(isPathInside(INSTALL_ROOT, "C:\\Program Files\\Spherse Bak\\proj", path.win32)).toBe(false);
    expect(isPathInside(INSTALL_ROOT, "C:\\Program Files\\Spherse.old\\proj", path.win32)).toBe(false);
    expect(isPathInside(WIN_ROOT, "C:\\Users\\me\\proj-bak\\secret.md", path.win32)).toBe(false);
  });

  it("misses other drives and parent traversal", () => {
    expect(isPathInside(WIN_ROOT, "D:\\Users\\me\\proj\\a.md", path.win32)).toBe(false);
    expect(isPathInside(WIN_ROOT, "C:\\Users\\me\\proj\\..\\proj2\\a.md", path.win32)).toBe(false);
  });

  it("is selected by the host platform without an explicit implementation", () => {
    const original = process.platform;
    try {
      Object.defineProperty(process, "platform", { value: "win32" });
      expect(isPathInside(WIN_ROOT, "C:\\Users\\me\\proj\\index.html")).toBe(true);
    } finally {
      Object.defineProperty(process, "platform", { value: original });
    }
  });

  it("does not depend on the host platform: the same win32 strings are outside under posix", () => {
    expect(isPathInside(WIN_ROOT, "C:\\Users\\me\\proj\\index.html", path.posix)).toBe(false);
  });
});

describe("os-path resolveOsPath with the win32 implementation", () => {
  it("returns the same absolute path as path.win32.resolve for C:\\ style roots", () => {
    expect(resolveOsPath(WIN_ROOT, "index.html", path.win32)).toBe(path.win32.resolve(WIN_ROOT, "index.html"));
    expect(resolveOsPath(WIN_ROOT, "index.html", path.win32)).toBe("C:\\Users\\me\\proj\\index.html");
  });

  it("normalizes separators, dots and in-root .. before resolving", () => {
    expect(resolveOsPath(WIN_ROOT, "docs\\..\\index.html", path.win32)).toBe(
      path.win32.resolve(WIN_ROOT, "index.html"),
    );
    expect(resolveOsPath(WIN_ROOT, ".\\docs\\guide.md", path.win32)).toBe(
      path.win32.resolve(WIN_ROOT, "docs/guide.md"),
    );
    expect(resolveOsPath(WIN_ROOT, "docs\\\\", path.win32)).toBe(path.win32.resolve(WIN_ROOT, "docs"));
    expect(resolveOsPath(WIN_ROOT, ".", path.win32)).toBe(path.win32.resolve(WIN_ROOT));
  });

  it("rejects inputs that leave the project instead of resolving them", () => {
    expect(() => resolveOsPath(WIN_ROOT, "..\\outside.md", path.win32)).toThrow(AccessDeniedError);
    expect(() => resolveOsPath(WIN_ROOT, "D:\\elsewhere\\a.md", path.win32)).toThrow(AccessDeniedError);
    expect(() => resolveOsPath(WIN_ROOT, "\\\\server\\share\\a.md", path.win32)).toThrow(AccessDeniedError);
  });
});

describe("os-path mirrors the shared POSIX functions where both apply", () => {
  const root = "/tmp/spherse-project";
  const inputs = [
    "notes/a.md",
    `${root}/notes/a.md`,
    "notes\\a.md",
    `${root}\\notes\\a.md`,
    "./notes/../notes/a.md",
    "notes/",
    ".",
    "",
  ];

  it("resolveOsPath with the posix implementation equals resolveProjectPath for every accepted spelling", () => {
    for (const input of inputs) {
      expect(resolveOsPath(root, input, path.posix), input).toBe(resolveProjectPath(root, input));
    }
  });

  it("agrees with the POSIX containment on POSIX-style paths", () => {
    expect(isPathInside(root, `${root}/notes/a.md`, path.posix)).toBe(true);
    expect(isPathInside(root, "/tmp/spherse-project-bak/secret.md", path.posix)).toBe(false);
  });

  it("rejects the same escaping inputs", () => {
    expect(() => resolveOsPath(root, "../outside.md", path.posix)).toThrow(AccessDeniedError);
    expect(() => resolveOsPath(root, "/etc/passwd", path.posix)).toThrow(AccessDeniedError);
  });

  it("uses host semantics by default", () => {
    expect(resolveOsPath(root, "notes/a.md")).toBe(path.resolve(root, "notes/a.md"));
    expect(isPathInside(root, `${root}/notes/a.md`)).toBe(true);
  });
});
