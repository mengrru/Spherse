import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantImages } from "@earendil-works/pi-ai";
import { ModelsService } from "../../../services/models/models-service.js";
import { createModels } from "../../services/models/helpers.js";

const IMAGE = {
  api: "zhipu-images",
  provider: "zhipu",
  model: "glm-image",
  output: [],
  stopReason: "stop",
  timestamp: 1,
} as AssistantImages;

describe("ModelsService image generation surface", () => {
  let models: ModelsService;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const imageSettings = (defaultModel: string, providerKeys: Record<string, string>) => ({
    providerKeys: {},
    customProviders: [],
    image: { defaultModel, providerKeys },
  });

  it("reports no image model until one is configured together with its provider key", async () => {
    models = await createModels();

    expect(models.getImageModel()).toBeUndefined();

    models.configure(imageSettings("zhipu/glm-image", {}));
    expect(models.getImageModel()).toBeUndefined();

    models.configure(imageSettings("zhipu/glm-image", { zhipu: "  " }));
    expect(models.getImageModel()).toBeUndefined();

    models.configure(imageSettings("zhipu/glm-image", { zhipu: " zhipu-key " }));
    expect(models.getImageModel()).toBe("zhipu/glm-image");

    models.configure(imageSettings("glm-image", { glm: "k" }));
    expect(models.getImageModel()).toBeUndefined();

    models.configure(imageSettings("", {}));
    expect(models.getImageModel()).toBeUndefined();
  });

  it("generateImage resolves the image model, attaches the provider key and passes the options through", async () => {
    models = await createModels();
    models.configure(imageSettings("zhipu/glm-image", { zhipu: "zhipu-key", openai: "openai-key" }));
    const generateImages = vi.spyOn(models.getChatModels(), "generateImages").mockResolvedValue(IMAGE);
    const controller = new AbortController();

    const result = await models.generateImage("openai/gpt-image-1", { input: [{ type: "text", text: "a cat" }] }, {
      size: "1024x1024",
      quality: "high",
      signal: controller.signal,
    });

    expect(result).toBe(IMAGE);
    expect(generateImages).toHaveBeenCalledTimes(1);
    const [model, context, options] = generateImages.mock.calls[0];
    expect(model).toMatchObject({ id: "gpt-image-1", provider: "openai", type: "image" });
    expect(context).toEqual({ input: [{ type: "text", text: "a cat" }] });
    expect(options).toMatchObject({ apiKey: "openai-key", size: "1024x1024", quality: "high", signal: controller.signal });
  });

  it("generateImage strips size and quality when targeting openrouter image models", async () => {
    models = await createModels();
    const openrouterModels = models.getImageSupportedProviders()["openrouter"].models;
    expect(openrouterModels.length).toBeGreaterThan(0);
    const targetId = `openrouter/${openrouterModels[0].id}`;
    models.configure(imageSettings(targetId, { openrouter: "or-key" }));
    const generateImages = vi.spyOn(models.getChatModels(), "generateImages").mockResolvedValue(IMAGE);
    const controller = new AbortController();

    const result = await models.generateImage(targetId, { input: [{ type: "text", text: "a cat" }] }, {
      size: "1024x1024",
      quality: "high",
      signal: controller.signal,
    });

    expect(result).toBe(IMAGE);
    expect(generateImages).toHaveBeenCalledTimes(1);
    const [, , options] = generateImages.mock.calls[0];
    expect(options).toEqual({ apiKey: "or-key", signal: controller.signal });
  });

  it("generateImage hands the provider an undefined key when that provider has none", async () => {
    models = await createModels();
    models.configure(imageSettings("zhipu/glm-image", { zhipu: "zhipu-key" }));
    const generateImages = vi.spyOn(models.getChatModels(), "generateImages").mockResolvedValue(IMAGE);

    await models.generateImage("seedream/doubao-seedream-4-0-250828", { input: [] }, { size: "1024x1024" });

    expect(generateImages.mock.calls[0][2]).toMatchObject({ apiKey: undefined, size: "1024x1024" });
  });

  it("generateImage returns null without calling the provider when the model cannot be resolved", async () => {
    models = await createModels();
    models.configure(imageSettings("zhipu/glm-image", { zhipu: "zhipu-key" }));
    const generateImages = vi.spyOn(models.getChatModels(), "generateImages").mockResolvedValue(IMAGE);

    await expect(models.generateImage("zhipu/no-such-model", { input: [] })).resolves.toBeNull();
    await expect(models.generateImage("glm-image", { input: [] })).resolves.toBeNull();

    expect(generateImages).not.toHaveBeenCalled();
  });

  it("configure keeps the image settings when the input omits them", async () => {
    models = await createModels();
    models.configure(imageSettings("zhipu/glm-image", { zhipu: "zhipu-key" }));

    models.configure({ providerKeys: { deepseek: "sk" }, customProviders: [] });

    expect(models.getImageModel()).toBe("zhipu/glm-image");
    expect(models.getProviderApiKey("deepseek")).toBe("sk");
  });

  it("supportsImageInput reports model image input capability and generateImage blocks text-only models", async () => {
    models = await createModels();
    models.configure(imageSettings("zhipu/glm-image", { zhipu: "z-key", openai: "o-key", google: "g-key" }));

    expect(models.supportsImageInput("zhipu/glm-image")).toBe(false);
    expect(models.supportsImageInput("openai/dall-e-3")).toBe(false);
    expect(models.supportsImageInput("openai/gpt-image-1")).toBe(true);
    expect(models.supportsImageInput("google/gemini-2.5-flash-image")).toBe(true);
    expect(models.supportsImageInput("seedream/doubao-seedream-4-5-251128")).toBe(true);

    const generateImages = vi.spyOn(models.getChatModels(), "generateImages");
    const rejected = await models.generateImage("openai/dall-e-3", {
      input: [
        { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
        { type: "text", text: "edit" },
      ],
    });

    expect(rejected?.stopReason).toBe("error");
    expect(rejected?.errorMessage).toContain("openai/dall-e-3");
    expect(generateImages).not.toHaveBeenCalled();
  });
});
