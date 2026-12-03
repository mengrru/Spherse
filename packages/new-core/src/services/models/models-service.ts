import type { Models } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { Service, type Context } from "../../cordis.js";
import type { CustomProviderDef, ProviderCatalog, SamplingParams } from "../../types.js";
import { ModelCatalog } from "./catalog.js";

export interface ModelsConfigureInput {
  providerKeys: Record<string, string>;
  customProviders: CustomProviderDef[];
}

export interface ModelsHandle {
  getSupportedProviders(): ProviderCatalog;
  getImageSupportedProviders(): ProviderCatalog;
  setProviderApiKeys(keys: Record<string, string>): void;
  syncCustomProviders(defs: CustomProviderDef[], apiKeys: Record<string, string>): void;
  configure(input: ModelsConfigureInput): void;
}

export class ModelsService extends Service implements ModelsHandle {
  private readonly catalog: ModelCatalog;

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
