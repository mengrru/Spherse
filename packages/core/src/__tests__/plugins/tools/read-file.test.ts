import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { llmAccessPolicy } from "../../../services/access/access-policy.js";
import { createReadFileTool } from "../../../plugins/fs/tools/read-file.js";
import { cleanupDir, createTempProject, writeFile, firstText } from "../../helpers.js";
import { readDeps } from "./helpers.js";

describe("createReadFileTool", () => {
  let projectRoot: string;

  beforeEach(async () => {
    projectRoot = await createTempProject();
  });

  afterEach(async () => {
    await cleanupDir(projectRoot);
  });

  it("reads an existing file", async () => {
    await writeFile(projectRoot, "hello.txt", "hello world");
    const tool = createReadFileTool(readDeps(projectRoot));
    const result = await tool.execute("tc1", { path: "hello.txt" }, undefined as any);
    expect(firstText(result)).toBe("hello world");
    expect(result.details).toEqual({ path: "hello.txt", size: 11 });
  });

  it("reads a nested file", async () => {
    await writeFile(projectRoot, "docs/notes.md", "# Notes");
    const tool = createReadFileTool(readDeps(projectRoot));
    const result = await tool.execute("tc1", { path: "docs/notes.md" }, undefined as any);
    expect(firstText(result)).toBe("# Notes");
  });

  it("returns error for non-existent file", async () => {
    const tool = createReadFileTool(readDeps(projectRoot));
    const result = await tool.execute("tc1", { path: "missing.txt" }, undefined as any);
    expect(firstText(result)).toContain("Error");
    expect(result.details).toBeUndefined();
  });

  it("denies reading a blocked file and includes the path", async () => {
    await writeFile(projectRoot, "secrets/key.md", "secret");
    const policy = llmAccessPolicy(projectRoot, ["secrets/key.md"]);
    const tool = createReadFileTool(readDeps(projectRoot, policy));

    const result = await tool.execute("tc1", { path: "secrets/key.md" }, undefined as any);

    expect(firstText(result)).toContain("Access denied");
    expect(firstText(result)).toContain("secrets/key.md");
    expect(firstText(result)).not.toBe("secret");
  });

  it("rejects path traversal with ../", async () => {
    const tool = createReadFileTool(readDeps(projectRoot));
    await expect(
      tool.execute("tc1", { path: "../../../etc/passwd" }, undefined as any),
    ).rejects.toThrow("Path traversal denied");
  });

  it("rejects path traversal with absolute path outside root", async () => {
    const tool = createReadFileTool(readDeps(projectRoot));
    await expect(
      tool.execute("tc1", { path: "/etc/passwd" }, undefined as any),
    ).rejects.toThrow("Path traversal denied");
  });

  async function writeBinary(relativePath: string, bytes: Buffer): Promise<void> {
    const fullPath = path.join(projectRoot, relativePath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, bytes);
  }

  it("refuses binary files and does not return garbled content", async () => {
    const binary = Buffer.from([0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x00, 0xff, 0xfe, 0xfd]);
    await writeBinary("data/store.db", binary);
    const tool = createReadFileTool(readDeps(projectRoot));

    const result = await tool.execute("tc1", { path: "data/store.db" }, undefined as any);

    expect(firstText(result)).toContain("binary file");
    expect(firstText(result)).toContain("data/store.db");
    expect(result.details).toEqual({ path: "data/store.db", binary: true, image: false, size: 10 });
    expect(firstText(result)).not.toContain("\u0000");
  });

  it("loads PNG, JPEG, WebP, and extensionless binary images directly as ImageContent on vision models", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const webp = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x12, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x00]);
    await writeBinary("assets/photo.png", png);
    await writeBinary("assets/pic.jpg", jpg);
    await writeBinary(".spherse/attachments/a.webp", webp);
    await writeBinary("assets/noext", png);

    const tool = createReadFileTool({ ...readDeps(projectRoot), supportsImageInput: () => true });

    const pngRes = await tool.execute("tc1", { path: "assets/photo.png", offset: 5, limit: 2 }, undefined as any);
    expect(pngRes.content).toEqual([
      { type: "text", text: "Loaded image `assets/photo.png` (image/png, 10 B)." },
      { type: "image", data: png.toString("base64"), mimeType: "image/png" },
    ]);
    expect(pngRes.details).toEqual({
      path: "assets/photo.png",
      image: true,
      mimeType: "image/png",
      size: 10,
    });

    const jpgRes = await tool.execute("tc2", { path: "assets/pic.jpg" }, undefined as any);
    expect(jpgRes.content[1]).toEqual({
      type: "image",
      data: jpg.toString("base64"),
      mimeType: "image/jpeg",
    });

    const webpRes = await tool.execute("tc3", { path: ".spherse/attachments/a.webp" }, undefined as any);
    expect(webpRes.content[1]).toEqual({
      type: "image",
      data: webp.toString("base64"),
      mimeType: "image/webp",
    });

    const noextRes = await tool.execute("tc4", { path: "assets/noext" }, undefined as any);
    expect(noextRes.content[1]).toEqual({
      type: "image",
      data: png.toString("base64"),
      mimeType: "image/png",
    });
  });

  it("guides non-vision models to render_card and ocr_document without returning ImageContent or recommending image_search", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    await writeBinary("assets/photo.png", png);
    const tool = createReadFileTool({ ...readDeps(projectRoot), supportsImageInput: () => false });

    const result = await tool.execute("tc1", { path: "assets/photo.png" }, undefined as any);

    expect(result.content).toHaveLength(1);
    expect(firstText(result)).toContain("does not support image input");
    expect(firstText(result)).toContain("render_card");
    expect(firstText(result)).toContain("ocr_document");
    expect(firstText(result)).not.toContain("image_search");
    expect(result.details).toEqual({
      path: "assets/photo.png",
      binary: true,
      image: true,
      mimeType: "image/png",
      size: 10,
      visionUnsupported: true,
    });
  });

  it("rejects oversized (>5 MiB), empty, and spoofed image files, while reading SVG and GIF89a-prefixed text normally", async () => {
    const hugePng = Buffer.alloc(5 * 1024 * 1024 + 1, 0);
    hugePng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    await writeBinary("assets/huge.png", hugePng);
    await writeBinary("assets/empty.png", Buffer.alloc(0));
    await writeFile(projectRoot, "assets/fake.png", "not-actually-a-png");
    await writeFile(projectRoot, "docs/gif-spec.txt", "GIF89a header specification");
    await writeFile(projectRoot, "assets/icon.svg", "<svg><circle r=\"1\"/></svg>");
    await writeBinary("assets/anim.gif", Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x00, 0x01]));

    const deps = readDeps(projectRoot);
    const readSpy = vi.spyOn(deps.fsPort, "readBinaryFile");
    const tool = createReadFileTool({ ...deps, supportsImageInput: () => true });

    const hugeRes = await tool.execute("tc-huge", { path: "assets/huge.png" }, undefined as any);
    expect(firstText(hugeRes)).toContain("exceeding");
    expect(readSpy).not.toHaveBeenCalled();

    const emptyRes = await tool.execute("tc-empty", { path: "assets/empty.png" }, undefined as any);
    expect(firstText(emptyRes)).toContain("empty image file");

    const fakeRes = await tool.execute("tc-fake", { path: "assets/fake.png" }, undefined as any);
    expect(firstText(fakeRes)).toContain("not a valid PNG, JPEG, or WebP image");
    expect(fakeRes.content.every((b) => b.type === "text")).toBe(true);

    const gifTextRes = await tool.execute("tc-gif-txt", { path: "docs/gif-spec.txt" }, undefined as any);
    expect(firstText(gifTextRes)).toBe("GIF89a header specification");
    expect(gifTextRes.content).toHaveLength(1);

    const svgRes = await tool.execute("tc-svg", { path: "assets/icon.svg" }, undefined as any);
    expect(firstText(svgRes)).toBe('<svg><circle r="1"/></svg>');

    const gifBinRes = await tool.execute("tc-gif", { path: "assets/anim.gif" }, undefined as any);
    expect(gifBinRes.content).toHaveLength(1);
    expect(firstText(gifBinRes)).toContain("PNG, JPEG, and WebP");

    await writeBinary("assets/huge-noext", hugePng);
    const hugeNoExtRes = await tool.execute("tc-huge-noext", { path: "assets/huge-noext" }, undefined as any);
    expect(hugeNoExtRes.content).toHaveLength(1);
    expect(firstText(hugeNoExtRes)).toContain("exceeding");

    const statThrowDeps = readDeps(projectRoot);
    vi.spyOn(statThrowDeps.fsPort, "stat").mockRejectedValueOnce(new Error("EACCES"));
    const statThrowTool = createReadFileTool({ ...statThrowDeps, supportsImageInput: () => true });
    const statErrRes = await statThrowTool.execute("tc-stat-err", { path: "assets/photo.png" }, undefined as any);
    expect(firstText(statErrRes)).toContain("Error: file not found");
  });

  it("enforces deniedPaths on image files", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    await writeBinary("private/secret.png", png);
    const policy = llmAccessPolicy(projectRoot, ["private"]);
    const tool = createReadFileTool({ ...readDeps(projectRoot, policy), supportsImageInput: () => true });

    const res = await tool.execute("tc-deny", { path: "private/secret.png" }, undefined as any);
    expect(res.details).toMatchObject({ denied: true });
    expect(res.content).toHaveLength(1);
  });

  it("suggests ocr_document for PDF files but not for unsupported binary extensions like .db or .ico", async () => {
    await writeBinary("docs/report.pdf", Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00]));
    await writeBinary("assets/favicon.ico", Buffer.from([0x00, 0x00, 0x01, 0x00, 0x00]));
    const tool = createReadFileTool(readDeps(projectRoot));

    const pdf = await tool.execute("tc1", { path: "docs/report.pdf" }, undefined as any);
    expect(firstText(pdf)).toContain("ocr_document");

    const ico = await tool.execute("tc2", { path: "assets/favicon.ico" }, undefined as any);
    expect(firstText(ico)).not.toContain("ocr_document");
  });

  it("still reads text files that lack null bytes", async () => {
    await writeFile(projectRoot, "code.ts", "export const x = 1;\n");
    const tool = createReadFileTool(readDeps(projectRoot));

    const result = await tool.execute("tc1", { path: "code.ts" }, undefined as any);

    expect(firstText(result)).toBe("export const x = 1;\n");
    expect(result.details).toEqual({ path: "code.ts", size: 20 });
  });

  it("treats empty file as text", async () => {
    await writeBinary("empty.txt", Buffer.alloc(0));
    const tool = createReadFileTool(readDeps(projectRoot));

    const result = await tool.execute("tc1", { path: "empty.txt" }, undefined as any);

    expect(firstText(result)).toBe("");
    expect(result.details).toEqual({ path: "empty.txt", size: 0 });
  });

  it("reads a file given as an absolute path inside the project", async () => {
    await writeFile(projectRoot, "docs/notes.md", "# Notes");
    const tool = createReadFileTool(readDeps(projectRoot));
    const result = await tool.execute("tc1", { path: path.join(projectRoot, "docs/notes.md") }, undefined as any);
    expect(firstText(result)).toBe("# Notes");
  });

  it("treats backslash separators like forward slashes", async () => {
    await writeFile(projectRoot, "docs/notes.md", "# Notes");
    const tool = createReadFileTool(readDeps(projectRoot));
    const result = await tool.execute("tc1", { path: "docs\\notes.md" }, undefined as any);
    expect(firstText(result)).toBe("# Notes");
  });

  it("denies engine-internal meta files given as absolute in-root paths", async () => {
    await writeFile(projectRoot, ".spherse/agents/other/mcp.json", "{\"secret\":1}");
    await writeFile(projectRoot, ".spherse/agents/other/memory/core.md", "private memory");
    await writeFile(projectRoot, ".spherse/agents/other/sessions.db", "binary");
    const tool = createReadFileTool(readDeps(projectRoot));

    for (const rel of [
      ".spherse/agents/other/mcp.json",
      ".spherse/agents/other/memory/core.md",
      ".spherse/agents/other/sessions.db",
    ]) {
      const result = await tool.execute("tc1", { path: path.join(projectRoot, rel) }, undefined as any);
      expect(result.details).toMatchObject({ denied: true });
      expect(firstText(result)).toContain("Access denied");
      expect(firstText(result)).not.toContain("private memory");
    }
  });

  it("denies meta paths spelled with backslashes, like the forward-slash spelling", async () => {
    await writeFile(projectRoot, ".spherse/agents/other/mcp.json", "{\"secret\":1}");
    const tool = createReadFileTool(readDeps(projectRoot));

    const result = await tool.execute("tc1", { path: ".spherse\\agents\\other\\mcp.json" }, undefined as any);

    expect(result.details).toMatchObject({ denied: true });
    expect(firstText(result)).toContain("Access denied");
  });

  it("denies a denied path given as an absolute in-root path, like the relative spelling", async () => {
    await writeFile(projectRoot, "secrets/key.md", "secret");
    const policy = llmAccessPolicy(projectRoot, ["secrets"]);
    const tool = createReadFileTool(readDeps(projectRoot, policy));

    const absolute = await tool.execute("tc1", { path: path.join(projectRoot, "secrets/key.md") }, undefined as any);
    const relative = await tool.execute("tc1", { path: "secrets/key.md" }, undefined as any);

    expect(absolute.details).toMatchObject({ denied: true });
    expect(relative.details).toMatchObject({ denied: true });
    expect(firstText(absolute)).toContain('blocked by denied path "secrets"');
    expect(firstText(absolute)).not.toBe("secret");
  });

  it("rejects an absolute path outside the root even when a sibling project shares the prefix", async () => {
    const tool = createReadFileTool(readDeps(projectRoot));
    await expect(
      tool.execute("tc1", { path: `${projectRoot}-bak/secret.md` }, undefined as any),
    ).rejects.toThrow("Path traversal denied");
  });

  it("supports 1-based offset and limit pagination with continuation hints", async () => {
    const content = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
    await writeFile(projectRoot, "paged.txt", content);
    const tool = createReadFileTool(readDeps(projectRoot));

    const first = await tool.execute("tc1", { path: "paged.txt", offset: 2, limit: 3 }, undefined as any);
    const firstText = (first.content[0] as { text: string }).text;
    expect(firstText).toContain("line 2\nline 3\nline 4");
    expect(firstText).not.toContain("line 1");
    expect(firstText).not.toContain("line 5");
    expect(firstText).toContain("Showing lines 2-4 of 10");
    expect(firstText).toContain("offset=5, limit=3");
    expect(first.details).toMatchObject({ totalLines: 10, startLine: 2, endLine: 4, truncated: true });

    const last = await tool.execute("tc2", { path: "paged.txt", offset: 9, limit: 5 }, undefined as any);
    const lastText = (last.content[0] as { text: string }).text;
    expect(lastText).toContain("line 9\nline 10");
    expect(lastText).toContain("Showing lines 9-10 of 10");
    expect(lastText).toContain("End of file.");
    expect(last.details).toMatchObject({ totalLines: 10, startLine: 9, endLine: 10, truncated: false });
  });

  it("reports out-of-range offset clearly", async () => {
    await writeFile(projectRoot, "short.txt", "a\nb\n");
    const tool = createReadFileTool(readDeps(projectRoot));

    const result = await tool.execute("tc1", { path: "short.txt", offset: 10, limit: 5 }, undefined as any);
    expect((result.content[0] as { text: string }).text).toContain("has 2 line(s); requested offset 10 is past end of file");
    expect(result.details).toMatchObject({ totalLines: 2, offset: 10, returnedLines: 0, truncated: false });
  });

  it("auto-paginates large files within the 32KB single-page budget including footer", async () => {
    const big = Array.from({ length: 1200 }, (_, i) => `L${i + 1}: ${"a".repeat(60)}`).join("\n");
    await writeFile(projectRoot, "big.txt", big);
    const tool = createReadFileTool(readDeps(projectRoot));

    const result = await tool.execute("tc1", { path: "big.txt" }, undefined as any);
    const text = (result.content[0] as { text: string }).text;
    expect(text.length).toBeLessThanOrEqual(32_000);
    expect(text).toContain("L1:");
    expect(text).toContain("Use read_file with offset=");
    expect(result.details).toMatchObject({ totalLines: 1200, startLine: 1, truncated: true });
  });

  it("truncates an oversized single-line file without suggesting an out-of-range offset", async () => {
    await writeFile(projectRoot, "minified.js", "x".repeat(50_000));
    const tool = createReadFileTool(readDeps(projectRoot));

    const result = await tool.execute("tc1", { path: "minified.js" }, undefined as any);
    const text = (result.content[0] as { text: string }).text;
    expect(text.length).toBeLessThanOrEqual(32_000);
    expect(text).toContain("Showing truncated line 1 of 1");
    expect(text).not.toContain("offset=2");
    expect(result.details).toMatchObject({ totalLines: 1, startLine: 1, endLine: 1, truncated: true });
  });
});
