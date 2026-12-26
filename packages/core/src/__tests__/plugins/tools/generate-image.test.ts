import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import {
  createGenerateImageTool,
  MAX_REFERENCE_IMAGE_BYTES,
  MAX_TOTAL_REFERENCE_BYTES,
  type GenerateImageModels,
} from "../../../plugins/fs/tools/generate-image.js";
import { llmAccessPolicy } from "../../../services/access/access-policy.js";
import { NodeFsPort } from "@spherse/storage/node";
import { cleanupDir, createTempProject, pathExists, firstText } from "../../helpers.js";

const MOCK_B64 = "iVBORw0KGgo=";
const IMAGE_MODEL = "openrouter/google/test-image";
const REAL_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const REAL_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

function mockAssistantImages() {
  return {
    api: "openrouter-chat-images",
    provider: "openrouter",
    model: "test-model",
    output: [{ type: "image" as const, data: MOCK_B64, mimeType: "image/png" }],
    stopReason: "stop" as const,
    timestamp: Date.now(),
  };
}

describe("createGenerateImageTool", () => {
  let projectRoot: string;
  let models: {
    getImageModel: Mock<() => string | undefined>;
    generateImage: Mock<GenerateImageModels["generateImage"]>;
    supportsImageInput: Mock<(modelId: string) => boolean>;
  };

  const makeTool = (deniedPaths: string[] = []) =>
    createGenerateImageTool({
      projectRoot,
      fsPort: new NodeFsPort(projectRoot),
      policy: llmAccessPolicy(projectRoot, deniedPaths),
      models,
    });

  beforeEach(async () => {
    projectRoot = await createTempProject();
    models = {
      getImageModel: vi.fn<() => string | undefined>(() => IMAGE_MODEL),
      generateImage: vi.fn<GenerateImageModels["generateImage"]>(async () => mockAssistantImages()),
      supportsImageInput: vi.fn<(modelId: string) => boolean>(() => true),
    };
  });

  afterEach(async () => {
    await cleanupDir(projectRoot);
    vi.restoreAllMocks();
  });

  it("writes image to .spherse/generated-images/ and returns done details", async () => {
    const tool = makeTool();
    const onUpdate = vi.fn();

    const result = await tool.execute("tc1", { prompt: "一只猫" }, undefined, onUpdate);

    expect(result.details).toMatchObject({
      type: "image",
      cardType: "image",
      status: "done",
      prompt: "一只猫",
      model: IMAGE_MODEL,
      mimeType: "image/png",
    });
    const details = result.details as { path: string };
    expect(details.path).toMatch(/^\.spherse\/generated-images\//);

    const abs = path.join(projectRoot, details.path);
    expect(pathExists(projectRoot, details.path)).toBe(true);
    const written = await fs.readFile(abs);
    expect(written.equals(Buffer.from(MOCK_B64, "base64"))).toBe(true);
  });

  it("includes image storage path in content text", async () => {
    const onUpdate = vi.fn();

    const result = await makeTool().execute("tc1", { prompt: "一只猫" }, undefined, onUpdate);
    const details = result.details as { path: string };
    const contentText = firstText(result);

    expect(contentText).toContain("Saved to:");
    expect(contentText).toContain(details.path);

    const updateText = onUpdate.mock.calls[1][0].content[0].text;
    expect(updateText).toContain(details.path);
  });

  it("calls onUpdate twice: generating placeholder before generateImages, then done", async () => {
    const onUpdate = vi.fn();

    await makeTool().execute("tc1", { prompt: "test" }, undefined, onUpdate);

    expect(onUpdate).toHaveBeenCalledTimes(2);
    expect(onUpdate.mock.calls[0][0].details).toMatchObject({ type: "image", status: "generating" });
    expect(onUpdate.mock.calls[1][0].details).toMatchObject({ type: "image", status: "done" });

    expect(models.generateImage).toHaveBeenCalled();
  });

  it("asks the model service to generate the configured image model with the prompt", async () => {
    await makeTool().execute("tc1", { prompt: "a cat" }, undefined, undefined);

    expect(models.getImageModel).toHaveBeenCalled();
    expect(models.generateImage).toHaveBeenCalledWith(IMAGE_MODEL, { input: [{ type: "text", text: "a cat" }] }, {});
  });

  it("generates filename matching yyyyMMddHHmmss-UTC + 4 hex", async () => {
    const result = await makeTool().execute("tc1", { prompt: "x" }, undefined, undefined);
    const filename = path.basename((result.details as { path: string }).path);
    expect(filename).toMatch(/^\d{14}-[0-9a-f]{4}\.png$/);
  });

  it("returns error content without calling the model service when no image model is configured", async () => {
    models.getImageModel.mockReturnValue(undefined);
    const onUpdate = vi.fn();

    const result = await makeTool().execute("tc1", { prompt: "x" }, undefined, onUpdate);

    expect(firstText(result)).toContain("not configured");
    expect(result.details).toMatchObject({
      type: "image",
      cardType: "image",
      status: "error",
      errorMessage: "not-configured",
      errorCode: "not_configured",
    });
    expect(models.generateImage).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("returns a model-not-found error when the model service cannot resolve the model", async () => {
    models.generateImage.mockResolvedValue(null);
    const onUpdate = vi.fn();

    const result = await makeTool().execute("tc1", { prompt: "x" }, undefined, onUpdate);

    expect(firstText(result)).toContain(`unable to resolve model ${IMAGE_MODEL}`);
    expect(result.details).toMatchObject({
      type: "image",
      cardType: "image",
      status: "error",
      errorMessage: "model-not-found",
      errorCode: "model_not_found",
      errorParams: { model: IMAGE_MODEL },
    });
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it("returns error when generateImages stopReason is error", async () => {
    models.generateImage.mockResolvedValue({
      ...mockAssistantImages(),
      stopReason: "error",
      errorMessage: "upstream failed",
      output: [],
    });
    const onUpdate = vi.fn();

    const result = await makeTool().execute("tc1", { prompt: "x" }, undefined, onUpdate);

    expect(firstText(result)).toContain("Image generation failed");
    expect(onUpdate.mock.calls[1][0].details).toMatchObject({
      type: "image",
      cardType: "image",
      status: "error",
      errorCode: "provider_error",
      errorMessage: "upstream failed",
    });
  });

  it("returns a failure result when the model service throws", async () => {
    models.generateImage.mockRejectedValue(new Error("network down"));
    const onUpdate = vi.fn();

    const result = await makeTool().execute("tc1", { prompt: "x" }, undefined, onUpdate);

    expect(firstText(result)).toBe("Image generation failed: network down");
    expect(result.details).toEqual({
      type: "image",
      cardType: "image",
      status: "error",
      prompt: "x",
      errorMessage: "network down",
      errorCode: "provider_error",
    });
    expect(onUpdate.mock.calls[1][0].details).toEqual(result.details);
  });

  it("returns error when output has no image content", async () => {
    models.generateImage.mockResolvedValue({
      ...mockAssistantImages(),
      output: [{ type: "text", text: "no image" }],
    });
    const result = await makeTool().execute("tc1", { prompt: "x" }, undefined, undefined);
    expect(firstText(result)).toContain("Image generation failed");
    expect(result.details).toMatchObject({ cardType: "image", errorCode: "no_image_returned" });
  });

  it("uses the configured zhipu model when the service reports one", async () => {
    models.getImageModel.mockReturnValue("zhipu/glm-image");
    models.generateImage.mockResolvedValue({ ...mockAssistantImages(), api: "zhipu-images", provider: "zhipu", model: "glm-image" });

    const result = await makeTool().execute("tc1", { prompt: "x" }, undefined, undefined);

    expect(models.generateImage.mock.calls[0][0]).toBe("zhipu/glm-image");
    expect(result.details).toMatchObject({ model: "zhipu/glm-image" });
  });

  it("passes size and quality through to the generation options", async () => {
    await makeTool().execute("tc1", { prompt: "x", size: "1536x1024", quality: "high" }, undefined, undefined);

    expect(models.generateImage).toHaveBeenCalledTimes(1);
    expect(models.generateImage.mock.calls[0][2]).toEqual({ size: "1536x1024", quality: "high" });
  });

  it("omits size and quality from options when not provided", async () => {
    await makeTool().execute("tc1", { prompt: "x" }, undefined, undefined);

    const passedOptions = models.generateImage.mock.calls[0][2]!;
    expect(passedOptions.size).toBeUndefined();
    expect(passedOptions.quality).toBeUndefined();
  });

  it("forwards the abort signal to the generation options", async () => {
    const controller = new AbortController();

    await makeTool().execute("tc1", { prompt: "x" }, controller.signal, undefined);

    expect(models.generateImage.mock.calls[0][2]!.signal).toBe(controller.signal);
  });

  it("handles stopReason aborted with a clear error card instead of missing-image error", async () => {
    models.generateImage.mockResolvedValue({
      ...mockAssistantImages(),
      stopReason: "aborted",
      errorMessage: "aborted",
      output: [],
    });

    const result = await makeTool().execute("tc1", { prompt: "x" }, undefined, undefined);
    expect(result.details).toMatchObject({ status: "error", errorMessage: "aborted" });
    expect(firstText(result)).toContain("aborted");
  });

  it("loads reference images from attachments, generated-images, and project files", async () => {
    await fs.mkdir(path.join(projectRoot, ".spherse/attachments"), { recursive: true });
    await fs.mkdir(path.join(projectRoot, ".spherse/generated-images"), { recursive: true });
    await fs.mkdir(path.join(projectRoot, "assets"), { recursive: true });
    await fs.writeFile(path.join(projectRoot, ".spherse/attachments/a.png"), REAL_PNG);
    await fs.writeFile(path.join(projectRoot, ".spherse/generated-images/b.jpg"), REAL_JPEG);
    await fs.writeFile(path.join(projectRoot, "assets/c.png"), REAL_PNG);

    const result = await makeTool().execute(
      "tc1",
      {
        prompt: "merge all three",
        reference_images: [
          ".spherse/attachments/a.png",
          ".spherse/generated-images/b.jpg",
          "assets/c.png",
        ],
      },
      undefined,
      undefined,
    );

    expect(result.details.status).toBe("done");
    expect(models.generateImage).toHaveBeenCalledWith(
      IMAGE_MODEL,
      {
        input: [
          { type: "image", data: REAL_PNG.toString("base64"), mimeType: "image/png" },
          { type: "image", data: REAL_JPEG.toString("base64"), mimeType: "image/jpeg" },
          { type: "image", data: REAL_PNG.toString("base64"), mimeType: "image/png" },
          { type: "text", text: "merge all three" },
        ],
      },
      {},
    );
  });

  it("blocks reference images when model does not support image input, without reading disk", async () => {
    models.supportsImageInput.mockReturnValue(false);
    const onUpdate = vi.fn();

    const result = await makeTool().execute(
      "tc1",
      { prompt: "edit", reference_images: ["missing.png"] },
      undefined,
      onUpdate,
    );

    expect(result.details).toMatchObject({
      cardType: "image",
      status: "error",
      errorCode: "image_input_unsupported",
      errorParams: { model: IMAGE_MODEL },
    });
    expect(firstText(result)).toContain("does not support reference image input");
    expect(models.generateImage).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("enforces AccessPolicy (aiDeniedPaths & traversal), count, size, and magic-byte validation", async () => {
    await fs.mkdir(path.join(projectRoot, "secret"), { recursive: true });
    await fs.writeFile(path.join(projectRoot, "secret/a.png"), REAL_PNG);
    await fs.writeFile(path.join(projectRoot, "fake.png"), Buffer.from("<svg></svg>"));
    await fs.writeFile(path.join(projectRoot, "ok.png"), REAL_PNG);

    const denied = await makeTool(["secret"]).execute(
      "tc1",
      { prompt: "edit", reference_images: ["secret/a.png"] },
      undefined,
      undefined,
    );
    expect(denied.details.status).toBe("error");
    expect(firstText(denied)).toContain("Access denied");

    const traversal = await makeTool().execute(
      "tc1",
      { prompt: "edit", reference_images: ["../outside.png"] },
      undefined,
      undefined,
    );
    expect(traversal.details.status).toBe("error");

    const tooMany = await makeTool().execute(
      "tc1",
      { prompt: "edit", reference_images: ["ok.png", "ok.png", "ok.png", "ok.png", "ok.png"] },
      undefined,
      undefined,
    );
    expect(tooMany.details.status).toBe("error");
    expect(firstText(tooMany)).toContain("4");

    const badFormat = await makeTool().execute(
      "tc1",
      { prompt: "edit", reference_images: ["fake.png"] },
      undefined,
      undefined,
    );
    expect(badFormat.details).toMatchObject({ status: "error", errorCode: "reference_unsupported_mime" });
    expect(firstText(badFormat)).toContain("unsupported format");

    const oversizePath = path.join(projectRoot, "huge.png");
    const oversize = Buffer.alloc(MAX_REFERENCE_IMAGE_BYTES + 1);
    REAL_PNG.copy(oversize);
    await fs.writeFile(oversizePath, oversize);
    const tooBig = await makeTool().execute(
      "tc1",
      { prompt: "edit", reference_images: ["huge.png"] },
      undefined,
      undefined,
    );
    expect(tooBig.details).toMatchObject({ status: "error", errorCode: "reference_too_large" });
    expect(firstText(tooBig)).toContain("per-image limit");

    const bigChunkSize = Math.floor(MAX_TOTAL_REFERENCE_BYTES / 3) + 1024;
    const chunkBuf = Buffer.alloc(bigChunkSize);
    REAL_PNG.copy(chunkBuf);
    await fs.writeFile(path.join(projectRoot, "m1.png"), chunkBuf);
    await fs.writeFile(path.join(projectRoot, "m2.png"), chunkBuf);
    await fs.writeFile(path.join(projectRoot, "m3.png"), chunkBuf);
    const totalTooBig = await makeTool().execute(
      "tc1",
      { prompt: "edit", reference_images: ["m1.png", "m2.png", "m3.png"] },
      undefined,
      undefined,
    );
    expect(totalTooBig.details).toMatchObject({ status: "error", errorCode: "reference_total_too_large" });
    expect(firstText(totalTooBig)).toContain("Total reference image size");
    expect(models.generateImage).not.toHaveBeenCalled();
  });
});
