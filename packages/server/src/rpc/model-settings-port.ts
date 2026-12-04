import type { ModelSettingsRequest } from "@spherse/contracts";
import type { ModelsHandle } from "@spherse/core/host";
import type { RpcModelSettings } from "@spherse/rpc/host";
import type { ModelSettingsStore } from "../model-settings.js";
import { applyModelSettings } from "../model-settings.js";
import type { ProjectRegistry } from "../registry.js";

export function createRpcModelSettings(
  store: ModelSettingsStore,
  models: ModelsHandle,
  registry: ProjectRegistry,
): RpcModelSettings {
  return {
    sanitize: () => store.sanitize(),
    apply: (req: unknown) => {
      const next = store.applyUpdate(req as ModelSettingsRequest);
      applyModelSettings(models, next);
      if (next.text.defaultModel) {
        registry.setDefaultModel(next.text.defaultModel);
      }
      registry.setSampling(next.text.sampling);
      registry.setThinkingLevel(next.text.thinkingLevel);
      return store.sanitize();
    },
  };
}
