import { parseContract, schemas } from "@spherse/contracts";
import type { RpcModelSettingsPort } from "../model-settings/port.js";
import { defineAppGroup } from "../registry/index.js";

export interface SettingsGlobalGroupConfig {
  modelSettings: RpcModelSettingsPort;
}

export const settingsGlobalGroup = defineAppGroup<SettingsGlobalGroupConfig>({
  name: "rpc-settings-global",
  inject: ["models"],
  methods: {
    "settings.supportedProviders": (ctx) => {
      const models = ctx.models;
      return () => parseContract(schemas.providerCatalog, models.getSupportedProviders());
    },
    "settings.imageProviders": (ctx) => {
      const models = ctx.models;
      return () => parseContract(schemas.providerCatalog, models.getImageSupportedProviders());
    },
    "settings.getModels": (_ctx, config) => {
      const { modelSettings } = config;
      return () => parseContract(schemas.modelSettingsResponse, modelSettings.sanitize());
    },
    "settings.updateModels": (_ctx, config) => {
      const { modelSettings } = config;
      return async (params) =>
        parseContract(schemas.modelSettingsResponse, await modelSettings.apply(params));
    },
    "settings.syncCloudAuth": (_ctx, config) => {
      const { modelSettings } = config;
      return async (params) => {
        if (!modelSettings.syncCloudAuth) {
          return { ok: true, defaultModel: modelSettings.sanitize().models.text.defaultModel };
        }
        return modelSettings.syncCloudAuth(params.authenticated);
      };
    },
  },
});
