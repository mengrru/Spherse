import { afterEach, describe, expect, it, vi } from "vitest";
import { RpcErrorCode, type MarketplaceManifestResponse, type MarketplacePromptManifestResponse } from "@spherse/contracts";
import { RpcAppError } from "../../host/errors.js";
import {
  createProjectMarketplaceClient,
  createPromptMarketplaceClient,
  createSkillMarketplaceClient,
  promptFallbackChain,
  type MarketplaceFetch,
} from "../../marketplace/index.js";

const SKILL_MANIFEST: MarketplaceManifestResponse = {
  schemaVersion: 1,
  generatedAt: "2026-12-06T00:00:00.000Z",
  skills: [
    {
      name: "demo-skill",
      description: "Demo",
      version: "1.0.0",
      zipUrl: "https://cdn.example.com/spherse/skills/demo-skill-1.0.0.zip",
      size: 100,
      updatedAt: "2026-12-06T00:00:00.000Z",
    },
  ],
};

const PROMPT_MANIFEST: MarketplacePromptManifestResponse = {
  schemaVersion: 1,
  generatedAt: "2026-12-06T00:00:00.000Z",
  language: "zh-cn",
  prompts: [
    {
      id: "p1",
      title: "Roleplay",
      description: "Desc",
      category: "Fun",
      content: "Act as...",
    },
  ],
};

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

function streamResponse(chunks: Uint8Array[], headers?: Record<string, string>): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers });
}

describe("marketplace clients (@spherse/rpc/marketplace)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("caches manifest within TTL, shares in-flight requests, and omits headers when none configured", async () => {
    let release!: (res: Response) => void;
    const fetchFn = vi.fn<MarketplaceFetch>(
      () => new Promise<Response>((resolve) => { release = resolve; }),
    );
    const client = createSkillMarketplaceClient({
      fetchFn,
      manifestUrl: "https://cdn.example.com/spherse/skills/manifest.json",
      cacheTtlMs: 30_000,
    });

    const p1 = client.getManifest();
    const p2 = client.getManifest();
    release(jsonResponse(SKILL_MANIFEST));

    const [m1, m2] = await Promise.all([p1, p2]);
    expect(m1).toEqual(SKILL_MANIFEST);
    expect(m2).toBe(m1);
    expect(await client.getManifest()).toBe(m1);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const init = fetchFn.mock.calls[0][1];
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect("headers" in (init ?? {})).toBe(false);
  });

  it("attaches headers only when headers callback returns non-empty object", async () => {
    const fetchFn = vi.fn<MarketplaceFetch>(async () => jsonResponse(SKILL_MANIFEST));
    const client = createSkillMarketplaceClient({
      fetchFn,
      manifestUrl: "https://cdn.example.com/spherse/skills/manifest.json",
      headers: () => ({ "User-Agent": "spherse-marketplace/1.0" }),
    });

    await client.getManifest();
    expect(fetchFn.mock.calls[0][1]?.headers).toEqual({ "User-Agent": "spherse-marketplace/1.0" });

    const emptyHeadersFetch = vi.fn<MarketplaceFetch>(async () =>
      jsonResponse(SKILL_MANIFEST, { headers: { "content-length": "" } }),
    );
    const noHeadersClient = createSkillMarketplaceClient({
      fetchFn: emptyHeadersFetch,
      manifestUrl: "https://cdn.example.com/spherse/skills/manifest.json",
      headers: () => ({}),
    });
    expect(await noHeadersClient.getManifest()).toEqual(SKILL_MANIFEST);
    expect("headers" in (emptyHeadersFetch.mock.calls[0][1] ?? {})).toBe(false);
  });

  it("refetches after TTL expiry and does not cache failed responses", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const fetchFn = vi
      .fn<MarketplaceFetch>()
      .mockResolvedValueOnce(new Response("down", { status: 503 }))
      .mockResolvedValueOnce(jsonResponse(SKILL_MANIFEST))
      .mockResolvedValueOnce(jsonResponse(SKILL_MANIFEST));
    const client = createSkillMarketplaceClient({
      fetchFn,
      manifestUrl: "https://cdn.example.com/spherse/skills/manifest.json",
      cacheTtlMs: 5_000,
    });

    await expect(client.getManifest()).rejects.toMatchObject({ code: RpcErrorCode.InternalError });
    expect(await client.getManifest()).toEqual(SKILL_MANIFEST);
    now += 4_999;
    expect(await client.getManifest()).toEqual(SKILL_MANIFEST);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    now += 1;
    expect(await client.getManifest()).toEqual(SKILL_MANIFEST);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("enforces streaming byte limit on manifest even without content-length header", async () => {
    const oversized = new Uint8Array(1024 * 1024 + 16).fill(0x20);
    const fetchFn = vi.fn<MarketplaceFetch>(async () => streamResponse([oversized]));
    const client = createSkillMarketplaceClient({
      fetchFn,
      manifestUrl: "https://cdn.example.com/spherse/skills/manifest.json",
    });

    await expect(client.getManifest()).rejects.toMatchObject({
      code: RpcErrorCode.InternalError,
      message: expect.stringMatching(/exceeds size limit/),
    });
  });

  it("downloads zip bytes, validates same-origin, and maps failures to InternalError (-32603)", async () => {
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x05, 0x06]);
    const fetchFn = vi.fn<MarketplaceFetch>(async () => streamResponse([zipBytes.subarray(0, 2), zipBytes.subarray(2)]));
    const client = createProjectMarketplaceClient({
      fetchFn,
      manifestUrl: "https://cdn.example.com/spherse/projects/manifest.json",
    });

    const entry = {
      name: "demo",
      description: "d",
      version: "1.0.0",
      category: "cat",
      zipUrl: "https://cdn.example.com/spherse/projects/demo.zip",
      size: 4,
      updatedAt: "2026-12-06T00:00:00.000Z",
    };

    expect(await client.downloadZipBytes(entry)).toEqual(zipBytes);

    await expect(
      client.downloadZipBytes({ ...entry, zipUrl: "https://evil.example.net/demo.zip" }),
    ).rejects.toMatchObject({
      code: RpcErrorCode.InternalError,
      message: expect.stringMatching(/origin mismatch/),
    });
  });

  it("resolves prompt fallback chain and maps total 404 exhaustion to AppNotFound (100)", async () => {
    expect(promptFallbackChain("zh-tw")).toEqual(["zh-tw", "zh-cn", "en-us"]);
    expect(promptFallbackChain("fr-fr")).toEqual(["fr-fr", "en-us", "zh-cn"]);

    const fetchFn = vi.fn<MarketplaceFetch>(async (url) => {
      if (url.endsWith("/zh-tw.json")) return new Response("not found", { status: 404 });
      if (url.endsWith("/zh-cn.json")) return jsonResponse(PROMPT_MANIFEST);
      return new Response("not found", { status: 404 });
    });
    const client = createPromptMarketplaceClient({
      fetchFn,
      baseUrl: "https://cdn.example.com/spherse/prompts",
    });

    expect(await client.getPrompts("zh-tw")).toEqual(PROMPT_MANIFEST);
    expect(fetchFn.mock.calls.map((c) => c[0])).toEqual([
      "https://cdn.example.com/spherse/prompts/zh-tw.json",
      "https://cdn.example.com/spherse/prompts/zh-cn.json",
    ]);

    const always404 = createPromptMarketplaceClient({
      fetchFn: vi.fn<MarketplaceFetch>(async () => new Response("nope", { status: 404 })),
      baseUrl: "https://cdn.example.com/spherse/prompts",
    });
    const err = await always404.getPrompts("de-de").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RpcAppError);
    expect(err).toMatchObject({ code: RpcErrorCode.AppNotFound });
  });
});
