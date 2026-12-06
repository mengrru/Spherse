import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentHost, type AgentHost } from "../../../host/create-agent-host.js";
import { createProject } from "../../../node/index.js";
import { AccessDeniedError, NotFoundError, ValidationError } from "../../../errors.js";
import {
  assertUploadTargetPath,
  dedupeFileName,
  sanitizeUploadFilename,
} from "../../../services/project/upload.js";

describe("dedupeFileName", () => {
  it("returns the original name when there is no conflict", () => {
    expect(dedupeFileName(new Set(["b.txt"]), "a.txt")).toBe("a.txt");
  });

  it("appends a counter on conflict while keeping the extension", () => {
    expect(dedupeFileName(new Set(["a.txt"]), "a.txt")).toBe("a (1).txt");
    expect(dedupeFileName(new Set(["a.txt", "a (1).txt"]), "a.txt")).toBe("a (2).txt");
  });

  it("handles files without extension and dotfiles", () => {
    expect(dedupeFileName(new Set(["README"]), "README")).toBe("README (1)");
    expect(dedupeFileName(new Set([".env"]), ".env")).toBe(".env (1)");
  });

  it("compares case-insensitively to avoid silent overwrites on case-insensitive filesystems", () => {
    expect(dedupeFileName(new Set(["A.TXT"]), "a.txt")).toBe("a (1).txt");
  });
});

describe("sanitizeUploadFilename", () => {
  it("extracts the POSIX basename and trims surrounding whitespace", () => {
    expect(sanitizeUploadFilename("  hello.txt  ")).toBe("hello.txt");
    expect(sanitizeUploadFilename("../../evil.txt")).toBe("evil.txt");
    expect(sanitizeUploadFilename("foo/  spaced.txt  ")).toBe("spaced.txt");
  });

  it("rejects empty names, dot segments, separators, colons, and control characters", () => {
    for (const invalid of ["", "   ", ".", "..", "foo/ . ", "a:b.txt", "a\\b.txt", "a\0b.txt", "a\nb.txt"]) {
      expect(() => sanitizeUploadFilename(invalid), JSON.stringify(invalid)).toThrow(ValidationError);
    }
  });
});

describe("assertUploadTargetPath", () => {
  it("permits project root and regular subdirectories", () => {
    expect(() => assertUploadTargetPath("")).not.toThrow();
    expect(() => assertUploadTargetPath("docs/sub")).not.toThrow();
  });

  it("rejects .spherse and its subtrees case-insensitively", () => {
    for (const target of [".spherse", ".spherse/attachments", ".spherse/skills", ".Spherse", ".SPHERSE/agents"]) {
      expect(() => assertUploadTargetPath(target), target).toThrow(AccessDeniedError);
    }
  });
});

describe("ProjectService uploadFile & assertUploadDir", () => {
  const openHosts: Array<{ host: AgentHost; root: string }> = [];

  afterEach(async () => {
    for (const item of openHosts.splice(0)) {
      await item.host.dispose();
      fs.rmSync(item.root, { recursive: true, force: true });
    }
  });

  async function openTempProject() {
    const host = await createAgentHost();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-core-upload-"));
    openHosts.push({ host, root });
    const handle = await createProject(host.ctx, { projectRoot: root, projectName: "Upload" });
    return { root, project: handle.project };
  }

  it("uploads to root and subdirectories with case-insensitive deduplication", async () => {
    const { root, project } = await openTempProject();
    fs.mkdirSync(path.join(root, "docs"));

    const first = await project.uploadFile("", "Report.PDF", new Uint8Array([1, 2, 3]));
    expect(first).toEqual({ path: "Report.PDF", bytes: 3, renamed: false });

    const second = await project.uploadFile("", "report.pdf", new Uint8Array([4, 5]));
    expect(second).toEqual({ path: "report (1).pdf", bytes: 2, renamed: true });
    expect([...fs.readFileSync(path.join(root, "Report.PDF"))]).toEqual([1, 2, 3]);
    expect([...fs.readFileSync(path.join(root, "report (1).pdf"))]).toEqual([4, 5]);

    const nested = await project.uploadFile("docs", "guide.md", new TextEncoder().encode("# Hi"));
    expect(nested).toEqual({ path: "docs/guide.md", bytes: 4, renamed: false });
  });

  it("serializes concurrent same-name uploads in the same directory without overwriting", async () => {
    const { root, project } = await openTempProject();

    const results = await Promise.all([
      project.uploadFile("", "dup.txt", new TextEncoder().encode("one")),
      project.uploadFile("", "dup.txt", new TextEncoder().encode("two")),
      project.uploadFile("", "dup.txt", new TextEncoder().encode("three")),
    ]);

    expect(results.map((r) => r.path).sort()).toEqual(["dup (1).txt", "dup (2).txt", "dup.txt"]);
    const contents = results.map((r) => fs.readFileSync(path.join(root, r.path), "utf-8")).sort();
    expect(contents).toEqual(["one", "three", "two"]);
  });

  it("rejects .spherse subtrees, traversal, missing dirs, and file targets", async () => {
    const { root, project } = await openTempProject();
    fs.mkdirSync(path.join(root, ".spherse/attachments"), { recursive: true });
    fs.mkdirSync(path.join(root, ".spherse/skills"), { recursive: true });
    fs.writeFileSync(path.join(root, "plain.txt"), "hello");
    const payload = new Uint8Array([1]);

    for (const dir of [".spherse", ".spherse/attachments", ".spherse/skills", ".Spherse/skills", "../outside"]) {
      await expect(project.assertUploadDir(dir), dir).rejects.toThrow(AccessDeniedError);
      await expect(project.uploadFile(dir, "x.txt", payload), dir).rejects.toThrow(AccessDeniedError);
    }

    await expect(project.assertUploadDir("no-such-dir")).rejects.toThrow(NotFoundError);
    await expect(project.uploadFile("no-such-dir", "x.txt", payload)).rejects.toThrow(NotFoundError);

    await expect(project.assertUploadDir("plain.txt")).rejects.toThrow(ValidationError);
    await expect(project.uploadFile("plain.txt", "x.txt", payload)).rejects.toThrow(ValidationError);
  });
});
