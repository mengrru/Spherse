import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { llmAccessPolicy } from "../../../services/access/access-policy.js";
import { createFetchUrlTool } from "../../../plugins/deepseek-tools/tools/fetch-url.js";
import { createImageSearchTool } from "../../../plugins/deepseek-tools/tools/image-search.js";
import { createOcrDocumentTool } from "../../../plugins/deepseek-tools/tools/ocr-document.js";
import { createWebSearchTool } from "../../../plugins/deepseek-tools/tools/web-search.js";
import { cleanupDir, createTempProject, firstText, writeFile } from "../../helpers.js";
import { readDeps } from "../tools/helpers.js";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a]);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("web_search tool", () => {
  it("calls POST /v1/tools/search with Bearer auth and formats structured results", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        type: "text",
        results: [
          {
            rerank_score: 2.5,
            title: "DeepSeek [V4] Release",
            url: "https://example.com/deepseek_(v4)",
            snippet: "Short snippet.",
            summary: "Detailed summary for LLM.",
            content: "",
            site_name: "Example\nNews",
            site_icon: null,
            date: "2026-06-01T08:00:00+08:00",
            authority: 3,
          },
          {
            title: "Unsafe",
            url: "javascript:alert(1)",
            snippet: "Should be dropped",
            summary: "Should be dropped",
            content: "",
          },
        ],
      }),
    );

    const tool = createWebSearchTool({ getApiKey: () => "sk-test-12345678", fetch: fetchMock });
    const res = await tool.execute(
      "tc-1",
      { query: "DeepSeek V4 site:example.com", count: 5, ori_question: "What is new?", need_content: false },
      undefined as never,
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.deepseek.com/v1/tools/search");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk-test-12345678");
    expect(JSON.parse(init.body as string)).toEqual({
      type: "text",
      query: "DeepSeek V4 site:example.com",
      count: 5,
      need_content: false,
      ori_question: "What is new?",
    });

    const text = firstText(res);
    expect(text).toContain("1. [DeepSeek \\[V4\\] Release](https://example.com/deepseek_%28v4%29)");
    expect(text).toContain("Example News · 2026-06-01T08:00:00+08:00");
    expect(text).toContain("Detailed summary for LLM.");
    expect(text).not.toContain("javascript:");
    expect(res.details).toEqual({
      query: "DeepSeek V4 site:example.com",
      count: 1,
      sources: [
        {
          title: "DeepSeek [V4] Release",
          url: "https://example.com/deepseek_(v4)",
          siteName: "Example News",
          date: "2026-06-01T08:00:00+08:00",
        },
      ],
    });
  });

  it("handles empty search results without throwing and caps oversized upstream responses at 50", async () => {
    const emptyFetch = vi.fn().mockResolvedValue(jsonResponse({ type: "text", results: [] }));
    const tool = createWebSearchTool({ getApiKey: () => "sk-test-12345678", fetch: emptyFetch });

    const res = await tool.execute("tc-1", { query: "unlikely-query" }, undefined as never);
    expect(firstText(res)).toContain("No search results found");
    expect(res.details).toMatchObject({ count: 0, sources: [] });

    const oversized = Array.from({ length: 65 }, (_, i) => ({
      title: `Result ${i}`,
      url: `https://example.com/${i}`,
      snippet: `s${i}`,
      summary: `sum${i}`,
      content: "",
    }));
    const bigFetch = vi.fn().mockResolvedValue(jsonResponse({ type: "text", results: oversized }));
    const bigTool = createWebSearchTool({ getApiKey: () => "sk-test-12345678", fetch: bigFetch });
    const bigRes = await bigTool.execute("tc-2", { query: "many" }, undefined as never);
    expect(bigRes.details?.count).toBe(50);
    expect(bigRes.details?.sources).toHaveLength(50);
  });

  it("fails fast when key is missing or query/count is invalid", async () => {
    const fetchMock = vi.fn();
    const noKey = createWebSearchTool({ getApiKey: () => undefined, fetch: fetchMock });
    await expect(noKey.execute("tc-1", { query: "hi" }, undefined as never)).rejects.toThrow(/DeepSeek API Key/);

    const tool = createWebSearchTool({ getApiKey: () => "sk-test-12345678", fetch: fetchMock });
    await expect(tool.execute("tc-2", { query: "   " }, undefined as never)).rejects.toThrow(/empty/i);
    await expect(tool.execute("tc-3", { query: "ok", count: 51 }, undefined as never)).rejects.toThrow(/1 and 50/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("fetch_url tool", () => {
  it("fetches public URL and formats title + source + markdown content", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ title: "Docs Title", content: "# Heading\n\nBody text." }),
    );
    const tool = createFetchUrlTool({ getApiKey: () => "sk-test-12345678", fetch: fetchMock });

    const res = await tool.execute("tc-1", { url: "https://example.com/guide" }, undefined as never);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.deepseek.com/v1/tools/fetch");
    expect(JSON.parse(init.body as string)).toEqual({ url: "https://example.com/guide" });
    expect(firstText(res)).toContain("# Docs Title\n\nSource: https://example.com/guide\n\n# Heading\n\nBody text.");
    expect(res.details).toEqual({
      url: "https://example.com/guide",
      title: "Docs Title",
      contentLength: 21,
    });
  });

  it("blocks localhost/private URLs before calling fetch", async () => {
    const fetchMock = vi.fn();
    const tool = createFetchUrlTool({ getApiKey: () => "sk-test-12345678", fetch: fetchMock });

    await expect(
      tool.execute("tc-1", { url: "http://127.0.0.1:8787/api/projects/p1/preview/__ticket/abc/index.html" }, undefined as never),
    ).rejects.toThrow(/localhost|private/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("image_search tool", () => {
  let projectRoot: string;

  beforeEach(async () => {
    projectRoot = await createTempProject();
  });

  afterEach(async () => {
    await cleanupDir(projectRoot);
  });

  async function writeBin(rel: string, data: Uint8Array) {
    const full = path.join(projectRoot, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, data);
  }

  it("performs text_to_image search and emits image_search cardType details", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        type: "text_to_image",
        results: [
          {
            image: {
              originurl: "https://img.example.com/poster.png",
              image_alt: "Poster Alt",
              url: "https://cdn.deepseek.com/img/1",
              thumbnail_url: "https://cdn.deepseek.com/thumb/1",
            },
            title: "Poster Page",
            url: "https://example.com/poster",
            snippet: "A poster snippet",
            summary: "A poster summary",
            content: [],
            site_name: "Example",
            date: "2026-06-01T08:00:00+08:00",
          },
        ],
      }),
    );

    const tool = createImageSearchTool({
      ...readDeps(projectRoot),
      getApiKey: () => "sk-test-12345678",
      fetch: fetchMock,
    });
    const res = await tool.execute("tc-1", { mode: "text", query: "poster", count: 3 }, undefined as never);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(init.body as string);
    expect(sent).toEqual({ type: "text_to_image", query: "poster", count: 3, need_content: false });
    expect("image" in sent).toBe(false);

    expect(res.details).toEqual({
      type: "image_search",
      cardType: "image_search",
      mode: "text",
      query: "poster",
      items: [
        {
          title: "Poster Page",
          pageUrl: "https://example.com/poster",
          imageUrl: "https://cdn.deepseek.com/img/1",
          thumbnailUrl: "https://cdn.deepseek.com/thumb/1",
          originUrl: "https://img.example.com/poster.png",
          imageAlt: "Poster Alt",
          snippet: "A poster snippet",
          siteName: "Example",
        },
      ],
    });
  });

  it("performs image_to_image search from workspace file using pure base64 and normalized region", async () => {
    await writeBin("assets/cat.png", PNG_BYTES);
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ type: "image_to_image", results: [] }));
    const tool = createImageSearchTool({
      ...readDeps(projectRoot),
      getApiKey: () => "sk-test-12345678",
      fetch: fetchMock,
    });

    const res = await tool.execute(
      "tc-1",
      {
        mode: "image",
        image_path: path.join(projectRoot, "assets/cat.png"),
        query: "similar cat",
        region: { x_min: 0.1, x_max: 0.9 },
      },
      undefined as never,
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(init.body as string);
    expect(sent.type).toBe("image_to_image");
    expect(sent.query).toBe("similar cat");
    expect(sent.image.base64).toBe(Buffer.from(PNG_BYTES).toString("base64"));
    expect(sent.image.base64).not.toContain("data:");
    expect(sent.image.region).toEqual({ x_min: 0.1, y_min: 0, x_max: 0.9, y_max: 1 });

    expect(res.details).toEqual({
      type: "image_search",
      mode: "image",
      query: "similar cat",
      imagePath: "assets/cat.png",
      items: [],
    });
    expect("cardType" in (res.details ?? {})).toBe(false);
  });

  it("rejects invalid mode/param combinations, spoofed images, and denied/outside paths", async () => {
    await writeFile(projectRoot, "assets/fake.png", "not an image");
    await writeBin("secrets/private.png", PNG_BYTES);
    await writeFile(projectRoot, ".spherse/agents/other/mcp.json", "{}");

    const fetchMock = vi.fn();
    const policy = llmAccessPolicy(projectRoot, ["secrets"]);
    const tool = createImageSearchTool({
      ...readDeps(projectRoot, policy),
      getApiKey: () => "sk-test-12345678",
      fetch: fetchMock,
    });

    await expect(
      tool.execute("tc-1", { mode: "text", query: "a", image_url: "https://example.com/a.png" }, undefined as never),
    ).rejects.toThrow(/only allowed/);

    await expect(
      tool.execute("tc-2", { mode: "image" }, undefined as never),
    ).rejects.toThrow(/Exactly one/);

    await expect(
      tool.execute("tc-3", { mode: "image", image_path: "assets/fake.png" }, undefined as never),
    ).rejects.toThrow(/Unsupported query image format/);

    await expect(
      tool.execute("tc-4", { mode: "image", image_path: "secrets/private.png" }, undefined as never),
    ).rejects.toThrow(/Access denied/);

    await expect(
      tool.execute("tc-5", { mode: "image", image_path: ".spherse\\agents\\other\\mcp.json" }, undefined as never),
    ).rejects.toThrow(/Access denied/);

    await expect(
      tool.execute("tc-6", { mode: "image", image_path: "../outside.png" }, undefined as never),
    ).rejects.toThrow(/Path traversal denied/);

    await expect(
      tool.execute("tc-7", { mode: "image", image_url: "http://127.0.0.1/a.png" }, undefined as never),
    ).rejects.toThrow(/localhost|private/i);

    await expect(
      tool.execute("tc-8", { mode: "image", image_url: "https://example.com/a.png", region: { x_min: 0.8, x_max: 0.2 } }, undefined as never),
    ).rejects.toThrow(/x_max > x_min/);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("supports image_url mode with need_content interleaved segments and enforces 32 MiB file cap", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        type: "image_to_image",
        results: [
          {
            image: {
              url: "https://cdn.deepseek.com/img/2",
              thumbnail_url: "https://cdn.deepseek.com/thumb/2",
              image_alt: "Poster",
            },
            title: "Interleaved Page",
            url: "https://example.com/p2",
            snippet: "Snip",
            summary: "Sum",
            content: [
              { type: "text", text: "Intro text." },
              { type: "image", img_url: "https://example.com/inline.png", img_alt: "Inline" },
            ],
            site_name: "Site",
          },
        ],
      }),
    );

    const deps = readDeps(projectRoot);
    const tool = createImageSearchTool({
      ...deps,
      getApiKey: () => "sk-test-12345678",
      fetch: fetchMock,
    });

    const res = await tool.execute(
      "tc-1",
      { mode: "image", image_url: "https://example.com/query.png", need_content: true },
      undefined as never,
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      type: "image_to_image",
      count: 10,
      need_content: true,
      image: { url: "https://example.com/query.png" },
    });
    expect(firstText(res)).toContain("Intro text.");
    expect(firstText(res)).toContain("![Inline](https://example.com/inline.png)");

    const hugeTool = createImageSearchTool({
      ...deps,
      fsPort: {
        ...deps.fsPort,
        stat: vi.fn().mockResolvedValue({ isFile: true, isDirectory: false, size: 33 * 1024 * 1024, mtimeMs: 0 }),
      },
      getApiKey: () => "sk-test-12345678",
      fetch: fetchMock,
    });
    await expect(
      hugeTool.execute("tc-2", { mode: "image", image_path: "assets/huge.png" }, undefined as never),
    ).rejects.toThrow(/32\.0 MiB/);
  });
});

describe("ocr_document tool", () => {
  let projectRoot: string;

  beforeEach(async () => {
    projectRoot = await createTempProject();
  });

  afterEach(async () => {
    await cleanupDir(projectRoot);
  });

  async function writeBin(rel: string, data: Uint8Array) {
    const full = path.join(projectRoot, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, data);
  }

  it("uploads exactly purpose + file fields, parses leading-newline JSON, sorts pages 1-based, and notes length truncation", async () => {
    await writeBin("docs/报告 (1).pdf", PDF_BYTES);
    let capturedFields: string[] = [];
    let capturedPurpose: unknown;
    let capturedFilename: string | undefined;
    let capturedMime: string | undefined;

    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      const fd = init.body as FormData;
      capturedFields = [...fd.keys()].sort();
      capturedPurpose = fd.get("purpose");
      const file = fd.get("file") as File;
      capturedFilename = file.name;
      capturedMime = file.type;
      return new Response(
        `\n\n${JSON.stringify({
          id: "ocr-1",
          object: "ocr.result",
          created: 1762790000,
          purpose: "rich_layout_recognition",
          page_count: 2,
          pages: [
            { index: 1, text: "Page two body", finish_reason: "length" },
            { index: 0, text: "Page one body", finish_reason: "stop" },
          ],
          usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 },
        })}`,
        { status: 200 },
      );
    });

    const tool = createOcrDocumentTool({
      ...readDeps(projectRoot),
      getApiKey: () => "sk-test-12345678",
      fetch: fetchMock,
    });

    const res = await tool.execute(
      "tc-1",
      { path: "docs\\报告 (1).pdf", purpose: "rich_layout_recognition" },
      undefined as never,
    );

    expect(capturedFields).toEqual(["file", "purpose"]);
    expect(capturedPurpose).toBe("rich_layout_recognition");
    expect(capturedFilename).toBe("document.pdf");
    expect(capturedMime).toBe("application/pdf");

    const text = firstText(res);
    expect(text).toContain("## Page 1 / 2\n\nPage one body");
    expect(text).toContain("## Page 2 / 2\n\nPage two body");
    expect(text).toContain("[Warning: page 2 reached output length limit");
    expect(text.indexOf("Page 1 / 2")).toBeLessThan(text.indexOf("Page 2 / 2"));
    expect(res.details).toEqual({
      path: "docs/报告 (1).pdf",
      purpose: "rich_layout_recognition",
      pageCount: 2,
      truncatedPages: [2],
      usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
    });
  });

  it("rejects disallowed extensions, spoofed PDF magic bytes, denied paths, and path traversal before network", async () => {
    await writeFile(projectRoot, ".env", "API_KEY=secret");
    await writeFile(projectRoot, "docs/fake.pdf", "SECRET_TEXT_NOT_A_PDF");
    await writeBin("secrets/doc.pdf", PDF_BYTES);
    await writeFile(projectRoot, ".spherse/agents/other/mcp.json", "{}");

    const fetchMock = vi.fn();
    const policy = llmAccessPolicy(projectRoot, ["secrets"]);
    const tool = createOcrDocumentTool({
      ...readDeps(projectRoot, policy),
      getApiKey: () => "sk-test-12345678",
      fetch: fetchMock,
    });

    await expect(tool.execute("tc-1", { path: ".env" }, undefined as never)).rejects.toThrow(
      /Unsupported file extension/,
    );
    await expect(tool.execute("tc-2", { path: "docs/fake.pdf" }, undefined as never)).rejects.toThrow(
      /signature/,
    );
    await expect(
      tool.execute("tc-3", { path: path.join(projectRoot, "secrets/doc.pdf") }, undefined as never),
    ).rejects.toThrow(/Access denied/);
    await expect(
      tool.execute("tc-4", { path: ".spherse/agents/other/mcp.json" }, undefined as never),
    ).rejects.toThrow(/Access denied/);
    await expect(tool.execute("tc-5", { path: "../outside.pdf" }, undefined as never)).rejects.toThrow(
      /Path traversal denied/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("handles single-page, empty-pages, mismatched image ext upload name, and 100 MiB size cap", async () => {
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    await writeBin("assets/renamed.png", jpegBytes);

    let uploadedName: string | undefined;
    let uploadedMime: string | undefined;
    let uploadedPurpose: unknown;
    const singleFetch = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      const fd = init.body as FormData;
      uploadedPurpose = fd.get("purpose");
      const file = fd.get("file") as File;
      uploadedName = file.name;
      uploadedMime = file.type;
      return jsonResponse({
        id: "ocr-single",
        object: "ocr.result",
        created: 1762790000,
        purpose: "text_recognition",
        page_count: 1,
        pages: [{ index: 0, text: "Only page text", finish_reason: "stop" }],
      });
    });

    const deps = readDeps(projectRoot);
    const singleTool = createOcrDocumentTool({
      ...deps,
      getApiKey: () => "sk-test-12345678",
      fetch: singleFetch,
    });
    const singleRes = await singleTool.execute("tc-1", { path: "assets/renamed.png" }, undefined as never);
    expect(uploadedPurpose).toBe("text_recognition");
    expect(uploadedName).toBe("document.jpg");
    expect(uploadedMime).toBe("image/jpeg");
    expect(firstText(singleRes)).toBe("Only page text");

    const emptyFetch = vi.fn().mockResolvedValue(
      jsonResponse({
        id: "ocr-empty",
        object: "ocr.result",
        created: 1762790000,
        purpose: "text_recognition",
        page_count: 0,
        pages: [],
      }),
    );
    const emptyTool = createOcrDocumentTool({
      ...deps,
      getApiKey: () => "sk-test-12345678",
      fetch: emptyFetch,
    });
    const emptyRes = await emptyTool.execute("tc-2", { path: "assets/renamed.png" }, undefined as never);
    expect(firstText(emptyRes)).toContain("returned no pages");

    const hugeTool = createOcrDocumentTool({
      ...deps,
      fsPort: {
        ...deps.fsPort,
        stat: vi.fn().mockResolvedValue({ isFile: true, isDirectory: false, size: 101 * 1024 * 1024, mtimeMs: 0 }),
      },
      getApiKey: () => "sk-test-12345678",
      fetch: emptyFetch,
    });
    await expect(hugeTool.execute("tc-3", { path: "docs/huge.pdf" }, undefined as never)).rejects.toThrow(
      /100\.0 MiB/,
    );
  });
});
