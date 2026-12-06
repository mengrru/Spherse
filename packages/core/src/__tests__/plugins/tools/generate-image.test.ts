import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { createGenerateImageTool, type GenerateImageModels } from "../../../plugins/fs/tools/generate-image.js";
import { NodeFsPort } from "../../../node/node-fs-port.js";
import { cleanupDir, createTempProject, pathExists } from "../../helpers.js";

const MOCK_B64 = "iVBORw0KGgo=";
const IMAGE_MODEL = "openrouter/google/test-image";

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
  };

  const makeTool = () => createGenerateImageTool({ projectRoot, fsPort: new NodeFsPort(projectRoot), models });

  beforeEach(async () => {
    projectRoot = await createTempProject();
    models = {
      getImageModel: vi.fn<() => string | undefined>(() => IMAGE_MODEL),
      generateImage: vi.fn<GenerateImageModels["generateImage"]>(async () => mockAssistantImages()),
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
    const contentText = result.content[0].text;

    expect(contentText).toContain("已保存至");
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

    expect(result.content[0].text).toContain("配置");
    expect(result.details).toMatchObject({ type: "image", status: "error", errorMessage: "not-configured" });
    expect(models.generateImage).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("returns a model-not-found error when the model service cannot resolve the model", async () => {
    models.generateImage.mockResolvedValue(null);
    const onUpdate = vi.fn();

    const result = await makeTool().execute("tc1", { prompt: "x" }, undefined, onUpdate);

    expect(result.content[0].text).toContain(`无法解析模型 ${IMAGE_MODEL}`);
    expect(result.details).toMatchObject({ type: "image", status: "error", errorMessage: "model-not-found" });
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

    expect(result.content[0].text).toContain("失败");
    expect(onUpdate.mock.calls[1][0].details).toMatchObject({ type: "image", status: "error" });
  });

  it("returns a failure result when the model service throws", async () => {
    models.generateImage.mockRejectedValue(new Error("network down"));
    const onUpdate = vi.fn();

    const result = await makeTool().execute("tc1", { prompt: "x" }, undefined, onUpdate);

    expect(result.content[0].text).toBe("图片生成失败：network down");
    expect(result.details).toEqual({ type: "image", status: "error", prompt: "x", errorMessage: "network down" });
    expect(onUpdate.mock.calls[1][0].details).toEqual(result.details);
  });

  it("returns error when output has no image content", async () => {
    models.generateImage.mockResolvedValue({
      ...mockAssistantImages(),
      output: [{ type: "text", text: "no image" }],
    });
    const result = await makeTool().execute("tc1", { prompt: "x" }, undefined, undefined);
    expect(result.content[0].text).toContain("失败");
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
});
