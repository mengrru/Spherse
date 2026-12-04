import { Type } from "@sinclair/typebox";
import { parseContract, schemas } from "@spherse/contracts";
import type { RpcModelSettingsPort } from "../model-settings/index.js";
import { defineAppGroup, method } from "../registry/index.js";

export interface SettingsGlobalGroupConfig {
  modelSettings: RpcModelSettingsPort;
}

export const settingsGlobalGroup = defineAppGroup<SettingsGlobalGroupConfig>({
  name: "rpc-settings-global",
  inject: ["models"],
  methods: {
    "settings.supportedProviders": method(Type.Object({}), (ctx) => {
      const models = ctx.models;
      return () => parseContract(schemas.providerCatalog, models.getSupportedProviders());
    }),
    "settings.imageProviders": method(Type.Object({}), (ctx) => {
      const models = ctx.models;
      return () => parseContract(schemas.providerCatalog, models.getImageSupportedProviders());
    }),
    "settings.getModels": method(Type.Object({}), (_ctx, config) => {
      const { modelSettings } = config;
      return () => parseContract(schemas.modelSettingsResponse, modelSettings.sanitize());
    }),
    "settings.updateModels": method(schemas.modelSettingsRequest, (_ctx, config) => {
      const { modelSettings } = config;
      return async (params) =>
        parseContract(schemas.modelSettingsResponse, await modelSettings.apply(params));
    }),
  },
});
