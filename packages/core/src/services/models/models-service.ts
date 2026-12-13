import type { AssistantImages, ImagesContext, Models } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { Service, type Context } from "../../cordis.js";
import type {
  CloudAuthStatus,
  CloudProviderConfig,
  CustomProviderDef,
  ProviderCatalog,
  SamplingParams,
} from "../../types.js";
import { ModelCatalog } from "./catalog.js";

export interface ModelsImageSettings {
  defaultModel: string;
  providerKeys: Record<string, string>;
}

export interface ModelsConfigureInput {
  providerKeys: Record<string, string>;
  customProviders: CustomProviderDef[];
  image?: ModelsImageSettings;
}

export interface ImageGenerationOptions {
  readonly size?: string;
  readonly quality?: string;
  readonly signal?: AbortSignal;
}

interface ImageModelRef {
  provider: string;
  modelId: string;
}

function splitImageModel(modelId: string): ImageModelRef | undefined {
  const slashIdx = modelId.indexOf("/");
  if (slashIdx <= 0) return undefined;
  return { provider: modelId.slice(0, slashIdx), modelId: modelId.slice(slashIdx + 1) };
}

export interface ModelsHandle {
  getSupportedProviders(): ProviderCatalog;
  getImageSupportedProviders(): ProviderCatalog;
  setProviderApiKeys(keys: Record<string, string>): void;
  syncCustomProviders(defs: CustomProviderDef[], apiKeys: Record<string, string>): void;
  configure(input: ModelsConfigureInput): void;
  configureCloudProvider(config: CloudProviderConfig | null): void;
  setCloudAuthStatus(status: CloudAuthStatus): void;
  isCloudProviderEnabled(): boolean;
  getRuntimeConfiguredProviders(): Record<string, boolean>;
}

export class ModelsService extends Service implements ModelsHandle {
  private readonly catalog: ModelCatalog;
  private readonly imageProviderKeys = new Map<string, string>();
  private imageModel: string | undefined;

  constructor(ctx: Context) {
    super(ctx, "models");
    this.catalog = new ModelCatalog();
  }

  setProviderApiKeys(keys: Record<string, string>): void {
    this.catalog.setProviderApiKeys(keys);
  }

  getProviderApiKey(providerId: string): string | undefined {
    return this.catalog.getProviderApiKey(providerId);
  }

  syncCustomProviders(defs: CustomProviderDef[], apiKeys: Record<string, string>): void {
    this.catalog.syncCustomProviders(defs, apiKeys);
  }

  configure(input: ModelsConfigureInput): void {
    this.catalog.setProviderApiKeys(input.providerKeys);
    this.catalog.syncCustomProviders(input.customProviders, input.providerKeys);
    if (input.image !== undefined) this.configureImage(input.image);
  }

  configureCloudProvider(config: CloudProviderConfig | null): void {
    this.catalog.configureCloudProvider(config);
  }

  setCloudAuthStatus(status: CloudAuthStatus): void {
    this.catalog.setCloudAuthStatus(status);
  }

  isCloudProviderEnabled(): boolean {
    return this.catalog.isCloudProviderEnabled();
  }

  getRuntimeConfiguredProviders(): Record<string, boolean> {
    return this.catalog.getRuntimeConfiguredProviders();
  }

  configureImage(settings: ModelsImageSettings): void {
    this.imageProviderKeys.clear();
    for (const [providerId, apiKey] of Object.entries(settings.providerKeys)) {
      const trimmed = apiKey?.trim();
      if (trimmed) this.imageProviderKeys.set(providerId, trimmed);
    }
    const model = settings.defaultModel?.trim();
    this.imageModel = model ? model : undefined;
  }

  getImageModel(): string | undefined {
    const model = this.imageModel;
    const target = model ? splitImageModel(model) : undefined;
    return model && target && this.imageProviderKeys.has(target.provider) ? model : undefined;
  }

  supportsImageInput(modelId: string): boolean {
    const target = splitImageModel(modelId);
    if (!target) return false;
    const model = this.catalog.getChatModels().getModelOfType("image", target.provider, target.modelId);
    return model !== undefined && Array.isArray(model.input) && model.input.includes("image");
  }

  async generateImage(
    modelId: string,
    context: ImagesContext,
    options?: ImageGenerationOptions,
  ): Promise<AssistantImages | null> {
    const target = splitImageModel(modelId);
    if (!target) return null;
    const models = this.catalog.getChatModels();
    const model = models.getModelOfType("image", target.provider, target.modelId);
    if (!model) return null;
    const hasImageInput = context.input.some((block) => block.type === "image");
    if (hasImageInput && (!Array.isArray(model.input) || !model.input.includes("image"))) {
      return {
        api: model.api,
        provider: model.provider,
        model: model.id,
        output: [],
        stopReason: "error",
        errorMessage: `Model "${modelId}" does not support image-to-image (reference images). Please select an image model that supports image input.`,
        timestamp: Date.now(),
      };
    }
    const forwarded =
      target.provider === "openrouter" && options !== undefined
        ? (({ size: _size, quality: _quality, ...rest }) => rest)(options)
        : options;
    return models.generateImages(model, context, {
      ...forwarded,
      apiKey: this.imageProviderKeys.get(target.provider),
    });
  }

  getSupportedProviders(): ProviderCatalog {
    return this.catalog.getSupportedProviders();
  }

  getImageSupportedProviders(): ProviderCatalog {
    return this.catalog.getImageSupportedProviders();
  }

  resolveModelById(modelId: string) {
    return this.catalog.resolveModelById(modelId);
  }

  getChatStreamFn(sampling?: SamplingParams): StreamFn {
    return this.catalog.getChatStreamFn(sampling);
  }

  getChatModels(): Models {
    return this.catalog.getChatModels();
  }

  getImageModels(): Models {
    return this.catalog.getChatModels();
  }
}

declare module "cordis" {
  interface Context {
    models: ModelsService;
  }
}
