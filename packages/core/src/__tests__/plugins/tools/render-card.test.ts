import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { llmAccessPolicy } from "../../../services/access/access-policy.js";
import { createRenderCardTool } from "../../../plugins/render/tools/render-card.js";
import { createTempProject, cleanupDir, writeFile, firstText } from "../../helpers.js";
import { readDeps } from "./helpers.js";

describe("createRenderCardTool", () => {
  let projectRoot: string;

  beforeEach(async () => {
    projectRoot = await createTempProject();
  });

  afterEach(async () => {
    await cleanupDir(projectRoot);
  });

  it("sends card data via onUpdate for inline HTML content", async () => {
    const tool = createRenderCardTool(readDeps(projectRoot));
    const onUpdate = vi.fn();
    const html = "<h1>Hello World</h1>";

    const result = await tool.execute(
      "tc1",
      { type: "html", content: html },
      undefined as any,
      onUpdate,
    );

    expect(onUpdate).toHaveBeenCalledTimes(1);
    const partialResult = onUpdate.mock.calls[0][0];
    expect(partialResult.details).toEqual({
      type: "html",
      html,
      title: undefined,
      width: undefined,
      height: 400,
      max_width: 800,
      max_height: 600,
    });
    expect(partialResult.details.file_path).toBeUndefined();
    expect(firstText(result)).toBe("HTML card rendered successfully");
  });

  it("sends card data with custom dimensions", async () => {
    const tool = createRenderCardTool(readDeps(projectRoot));
    const onUpdate = vi.fn();

    await tool.execute(
      "tc1",
      { type: "html", content: "<p>test</p>", width: 500, height: 300, max_width: 600, max_height: 500 },
      undefined as any,
      onUpdate,
    );

    const details = onUpdate.mock.calls[0][0].details;
    expect(details.width).toBe(500);
    expect(details.height).toBe(300);
    expect(details.max_width).toBe(600);
    expect(details.max_height).toBe(500);
  });

  it("sends card data with title", async () => {
    const tool = createRenderCardTool(readDeps(projectRoot));
    const onUpdate = vi.fn();

    await tool.execute(
      "tc1",
      { type: "html", content: "<p>test</p>", title: "My Card" },
      undefined as any,
      onUpdate,
    );

    const details = onUpdate.mock.calls[0][0].details;
    expect(details.title).toBe("My Card");
  });

  it("reads HTML from file_path", async () => {
    await writeFile(projectRoot, "output/report.html", "<h2>Report</h2>");
    const tool = createRenderCardTool(readDeps(projectRoot));
    const onUpdate = vi.fn();

    const result = await tool.execute(
      "tc1",
      { type: "html", file_path: "output/report.html" },
      undefined as any,
      onUpdate,
    );

    const details = onUpdate.mock.calls[0][0].details;
    expect(details.html).toBe("<h2>Report</h2>");
    expect(details.file_path).toBe("output/report.html");
    expect(firstText(result)).toBe("HTML card rendered successfully");
  });

  it("does not read image file_path as UTF-8 text (avoids garbled output)", async () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0xfd]);
    const imgPath = path.join(projectRoot, "assets/photo.png");
    await fs.mkdir(path.dirname(imgPath), { recursive: true });
    await fs.writeFile(imgPath, pngBytes);
    const tool = createRenderCardTool(readDeps(projectRoot));
    const onUpdate = vi.fn();

    const result = await tool.execute(
      "tc1",
      { type: "html", file_path: "assets/photo.png" },
      undefined as any,
      onUpdate,
    );

    const details = onUpdate.mock.calls[0][0].details;
    expect(details.type).toBe("html");
    expect(details.html).toBe("");
    expect(details.file_path).toBe("assets/photo.png");
    expect(firstText(result)).toBe("HTML card rendered successfully");
    expect(result.details).toBeDefined();
    expect(result.details?.cardType).toBe("html");
    expect(result.details?.file_path).toBe("assets/photo.png");
  });

  it("returns error when image file_path does not exist", async () => {
    const tool = createRenderCardTool(readDeps(projectRoot));
    const onUpdate = vi.fn();

    const result = await tool.execute(
      "tc1",
      { type: "html", file_path: "missing/pic.png" },
      undefined as any,
      onUpdate,
    );

    expect(firstText(result)).toContain("Error");
    expect(result.details?.error).toBe(true);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("denies blocked image file_path without reading it", async () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const imgPath = path.join(projectRoot, "secrets/pic.png");
    await fs.mkdir(path.dirname(imgPath), { recursive: true });
    await fs.writeFile(imgPath, pngBytes);
    const policy = llmAccessPolicy(projectRoot, ["secrets"]);
    const tool = createRenderCardTool(readDeps(projectRoot, policy));
    const onUpdate = vi.fn();

    const result = await tool.execute(
      "tc1",
      { type: "html", file_path: "secrets/pic.png" },
      undefined as any,
      onUpdate,
    );

    expect(firstText(result)).toContain("Access denied");
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("returns error when neither content nor file_path is provided", async () => {
    const tool = createRenderCardTool(readDeps(projectRoot));
    const onUpdate = vi.fn();

    const result = await tool.execute(
      "tc1",
      { type: "html" },
      undefined as any,
      onUpdate,
    );

    expect(firstText(result)).toContain("must provide");
    expect(result.details?.error).toBe(true);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("returns error when file_path does not exist", async () => {
    const tool = createRenderCardTool(readDeps(projectRoot));
    const onUpdate = vi.fn();

    const result = await tool.execute(
      "tc1",
      { type: "html", file_path: "nonexistent.html" },
      undefined as any,
      onUpdate,
    );

    expect(firstText(result)).toContain("Error");
    expect(result.details?.error).toBe(true);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("denies blocked file_path without returning HTML", async () => {
    await writeFile(projectRoot, "secrets/card.html", "<strong>secret</strong>");
    const policy = llmAccessPolicy(projectRoot, ["secrets"]);
    const tool = createRenderCardTool(readDeps(projectRoot, policy));
    const onUpdate = vi.fn();

    const result = await tool.execute(
      "tc1",
      { type: "html", file_path: "secrets/card.html" },
      undefined as any,
      onUpdate,
    );

    expect(firstText(result)).toContain("Access denied");
    expect(JSON.stringify(result.details)).not.toContain("<strong>secret</strong>");
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("rejects path traversal in file_path", async () => {
    const tool = createRenderCardTool(readDeps(projectRoot));

    await expect(
      tool.execute(
        "tc1",
        { type: "html", file_path: "../../../etc/passwd" },
        undefined as any,
        undefined as any,
      ),
    ).rejects.toThrow("Path traversal denied");
  });

  it("prefers file_path over content when both provided", async () => {
    await writeFile(projectRoot, "chart.html", "<canvas></canvas>");
    const tool = createRenderCardTool(readDeps(projectRoot));
    const onUpdate = vi.fn();

    await tool.execute(
      "tc1",
      { type: "html", content: "<p>inline</p>", file_path: "chart.html" },
      undefined as any,
      onUpdate,
    );

    const details = onUpdate.mock.calls[0][0].details;
    expect(details.html).toBe("<canvas></canvas>");
    expect(details.file_path).toBe("chart.html");
  });

  it("excludes html from return details to avoid context window waste", async () => {
    const tool = createRenderCardTool(readDeps(projectRoot));
    const html = "<h1>Card</h1>";

    const result = await tool.execute(
      "tc1",
      { type: "html", content: html, title: "Test", width: 500, height: 300 },
      undefined as any,
      undefined as any,
    );

    expect(result.details).toBeDefined();
    expect(result.details?.cardType).toBe("html");
    expect(result.details).not.toHaveProperty("html");
    expect(result.details?.title).toBe("Test");
    expect(result.details?.width).toBe(500);
    expect(result.details?.height).toBe(300);
    expect(result.details?.max_width).toBe(800);
    expect(result.details?.max_height).toBe(600);
    expect(result.details?.file_path).toBeUndefined();
  });

  it("excludes html from return details for file_path rendering", async () => {
    await writeFile(projectRoot, "output/report.html", "<h2>Report</h2>");
    const tool = createRenderCardTool(readDeps(projectRoot));

    const result = await tool.execute(
      "tc1",
      { type: "html", file_path: "output/report.html" },
      undefined as any,
      undefined as any,
    );

    expect(result.details).toBeDefined();
    expect(result.details?.cardType).toBe("html");
    expect(result.details).not.toHaveProperty("html");
    expect(result.details?.file_path).toBe("output/report.html");
  });

  it("refuses rendering non-raster files from .spherse/attachments regardless of case, while allowing raster images", async () => {
    await writeFile(projectRoot, ".spherse/attachments/evil.html", "<script>alert(1)</script>");
    await writeFile(projectRoot, ".spherse/attachments/evil.svg", "<svg onload='alert(1)'></svg>");
    const pngPath = path.join(projectRoot, ".spherse/attachments/safe.png");
    await fs.mkdir(path.dirname(pngPath), { recursive: true });
    await fs.writeFile(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const tool = createRenderCardTool(readDeps(projectRoot));
    for (const blocked of [
      ".spherse/attachments/evil.html",
      ".SPHERSE/attachments/evil.html",
      ".Spherse/ATTACHMENTS/evil.svg",
    ]) {
      const onUpdate = vi.fn();
      const res = await tool.execute(
        "tc-blocked",
        { type: "html", file_path: blocked },
        undefined as any,
        onUpdate,
      );
      expect(res.details).toMatchObject({ denied: true });
      expect(onUpdate).not.toHaveBeenCalled();
    }

    const onUpdatePng = vi.fn();
    const okRes = await tool.execute(
      "tc-png",
      { type: "html", file_path: ".spherse/attachments/safe.png" },
      undefined as any,
      onUpdatePng,
    );
    expect(okRes.details?.cardType).toBe("html");
    expect(onUpdatePng).toHaveBeenCalledTimes(1);
    expect(onUpdatePng.mock.calls[0][0].details.html).toBe("");
  });
});
