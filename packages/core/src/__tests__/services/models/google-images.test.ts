import { afterEach, describe, expect, it, vi } from "vitest";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import {
  GOOGLE_IMAGE_MODELS,
  generateImagesGoogle,
  normalizeGoogleImageConfig,
  resolveGoogleImageModel,
  withGoogleImages,
} from "../../../services/models/google-images.js";

const FLASH_MODEL = resolveGoogleImageModel("gemini-2.5-flash-image");
const PRO_MODEL = resolveGoogleImageModel("gemini-3-pro-image-preview");
const FLASH_31_MODEL = resolveGoogleImageModel("gemini-3.1-flash-image-preview");

describe("GOOGLE_IMAGE_MODELS & normalizeGoogleImageConfig", () => {
  it("registers the expected Gemini image lineup with text+image input", () => {
    expect(Object.keys(GOOGLE_IMAGE_MODELS)).toEqual([
      "gemini-2.5-flash-image",
      "gemini-3-pro-image-preview",
      "gemini-3.1-flash-image-preview",
    ]);
    for (const model of Object.values(GOOGLE_IMAGE_MODELS)) {
      expect(model.provider).toBe("google");
      expect(model.api).toBe("google-images");
      expect(model.input).toEqual(["text", "image"]);
      expect(model.output).toEqual(["text", "image"]);
    }
  });

  it("throws when resolving an unknown Google image model", () => {
    expect(() => resolveGoogleImageModel("unknown-model")).toThrow();
  });

  it("normalizes aspect ratios, known pixel sizes, and model-scoped imageSize tiers", () => {
    expect(normalizeGoogleImageConfig(FLASH_MODEL.id, undefined)).toBeUndefined();
    expect(normalizeGoogleImageConfig(FLASH_MODEL.id, "auto")).toBeUndefined();
    expect(normalizeGoogleImageConfig(FLASH_MODEL.id, "16:9")).toEqual({ aspectRatio: "16:9" });
    expect(normalizeGoogleImageConfig(FLASH_MODEL.id, "1024x1024")).toEqual({ aspectRatio: "1:1" });
    expect(normalizeGoogleImageConfig(FLASH_MODEL.id, "1536x1024")).toEqual({ aspectRatio: "3:2" });
    expect(normalizeGoogleImageConfig(FLASH_MODEL.id, "1024x1536")).toEqual({ aspectRatio: "2:3" });
    expect(normalizeGoogleImageConfig(FLASH_MODEL.id, "1792x1024")).toEqual({ aspectRatio: "16:9" });
    expect(normalizeGoogleImageConfig(FLASH_MODEL.id, "1024x1792")).toEqual({ aspectRatio: "9:16" });
    expect(normalizeGoogleImageConfig(FLASH_MODEL.id, "1200x900")).toEqual({ aspectRatio: "4:3" });
    expect(normalizeGoogleImageConfig(FLASH_MODEL.id, "999x123")).toBeUndefined();

    expect(normalizeGoogleImageConfig(FLASH_MODEL.id, "2K")).toBeUndefined();
    expect(normalizeGoogleImageConfig(PRO_MODEL.id, "2K")).toEqual({ imageSize: "2K" });
    expect(normalizeGoogleImageConfig(PRO_MODEL.id, "0.5K")).toBeUndefined();
    expect(normalizeGoogleImageConfig(FLASH_31_MODEL.id, "0.5k")).toEqual({ imageSize: "0.5K" });
  });
});

describe("generateImagesGoogle", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("sends x-goog-api-key header, reference inlineData before text, and extracts final image", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            finishReason: "STOP",
            content: {
              parts: [
                { text: "thinking draft", thought: true },
                { inlineData: { mimeType: "image/png", data: "RFJBRlQ=" }, thought: true },
                { text: "Done!" },
                { inlineData: { mimeType: "image/png", data: "RklOQUw=" } },
              ],
            },
          },
        ],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await generateImagesGoogle(
      FLASH_31_MODEL,
      {
        input: [
          { type: "text", text: "turn into watercolor" },
          { type: "image", data: "UkVG", mimeType: "image/jpeg" },
        ],
      },
      { apiKey: "gem-key", size: "2K" },
    );

    expect(result.stopReason).toBe("stop");
    const images = result.output.filter((b) => b.type === "image");
    expect(images).toEqual([{ type: "image", data: "RklOQUw=", mimeType: "image/png" }]);
    expect(result.output.some((b) => b.type === "text" && b.text === "thinking draft")).toBe(false);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image-preview:generateContent",
    );
    expect((init as RequestInit).headers).toMatchObject({ "x-goog-api-key": "gem-key" });
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.contents[0].parts).toEqual([
      { inlineData: { mimeType: "image/jpeg", data: "UkVG" } },
      { text: "turn into watercolor" },
    ]);
    expect(body.generationConfig).toEqual({
      responseModalities: ["TEXT", "IMAGE"],
      imageConfig: { imageSize: "2K" },
    });
  });

  it("rejects unsupported GIF reference images without calling fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await generateImagesGoogle(
      FLASH_MODEL,
      {
        input: [
          { type: "image", data: "R0lG", mimeType: "image/gif" },
          { type: "text", text: "edit" },
        ],
      },
      { apiKey: "gem-key" },
    );

    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toContain("image/gif");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("surfaces refusal text and blockReason when no final image is returned", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          promptFeedback: { blockReason: "SAFETY" },
          candidates: [
            {
              finishReason: "NO_IMAGE",
              content: { parts: [{ text: "Cannot generate that image" }] },
            },
          ],
        }),
      }),
    );

    const result = await generateImagesGoogle(
      FLASH_MODEL,
      { input: [{ type: "text", text: "blocked" }] },
      { apiKey: "gem-key" },
    );

    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toContain("SAFETY");
    expect(result.errorMessage).toContain("NO_IMAGE");
    expect(result.errorMessage).toContain("Cannot generate that image");
  });

  it("returns error on missing apiKey or HTTP failure, and aborted on pre-aborted signal", async () => {
    const missing = await generateImagesGoogle(FLASH_MODEL, { input: [{ type: "text", text: "hi" }] }, {});
    expect(missing.stopReason).toBe("error");

    const controller = new AbortController();
    controller.abort();
    const aborted = await generateImagesGoogle(
      FLASH_MODEL,
      { input: [{ type: "text", text: "hi" }] },
      { apiKey: "k", signal: controller.signal },
    );
    expect(aborted.stopReason).toBe("aborted");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        json: async () => ({ error: { message: "API key invalid" } }),
      }),
    );
    const failed = await generateImagesGoogle(
      FLASH_MODEL,
      { input: [{ type: "text", text: "hi" }] },
      { apiKey: "bad" },
    );
    expect(failed.stopReason).toBe("error");
    expect(failed.errorMessage).toBe("API key invalid");
  });
});

describe("withGoogleImages", () => {
  it("preserves chat models and appends Google image models", () => {
    const wrapped = withGoogleImages(googleProvider());
    expect(wrapped.id).toBe("google");
    expect(typeof wrapped.generateImages).toBe("function");
    expect(wrapped.getModels().length).toBeGreaterThan(0);
    expect(wrapped.getModels().every((m) => (m as { type?: string }).type !== "image")).toBe(true);
    const imageModels = (wrapped.getAllModels?.() ?? []).filter(
      (m) => (m as { type?: string }).type === "image",
    );
    expect(imageModels.map((m) => m.id)).toEqual([
      "gemini-2.5-flash-image",
      "gemini-3-pro-image-preview",
      "gemini-3.1-flash-image-preview",
    ]);
  });
});
