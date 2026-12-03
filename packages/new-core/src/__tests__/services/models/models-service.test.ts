import { describe, expect, it } from "vitest";
import { Context, symbols } from "../../../cordis.js";
import { ENABLED_PROVIDERS } from "../../../services/models/catalog.js";
import { ModelsService } from "../../../services/models/models-service.js";
import { createModels } from "./helpers.js";

const raw = (service: object): unknown => Reflect.get(service, symbols.original);

describe("ModelsService", () => {
  it("is provided as models and reaches components that inject it", async () => {
    const app = new Context();
    const fiber = app.use(ModelsService);
    await fiber;
    const seen: unknown[] = [];

    await app.use({
      name: "models-reader",
      inject: ["models"],
      apply(ctx: Context) {
        seen.push(ctx.models);
      },
    });

    expect(raw(seen[0] as object)).toBe(raw(app.models));
    expect(raw(fiber.ctx.models)).toBe(raw(app.models));
  });

  it("delegates text and image lookups to the catalog it owns", async () => {
    const models = await createModels();
    const catalog = models.getSupportedProviders();

    for (const id of ENABLED_PROVIDERS) {
      expect(catalog[id], `provider ${id}`).toBeDefined();
    }
    const imageCatalog = models.getImageSupportedProviders();
    for (const id of ["openai", "openrouter", "zhipu", "seedream"]) {
      expect(imageCatalog[id], `image provider ${id}`).toBeDefined();
    }
    expect(models.getImageModels()).toBe(models.getChatModels());
    expect(models.getImageModels().getModelOfType("image", "zhipu", "glm-image")?.id).toBe("glm-image");
  });

  it("configure updates provider keys and custom providers in place", async () => {
    const models = await createModels();
    const registry = models.getChatModels();

    models.configure({
      providerKeys: { deepseek: "sk-injected", "custom-foo": "sk-custom" },
      customProviders: [
        { id: "custom-foo", name: "Foo", baseUrl: "https://foo.example.com/v1", models: ["model-a"], keyless: false },
      ],
    });

    expect(models.getProviderApiKey("deepseek")).toBe("sk-injected");
    expect(models.getSupportedProviders()["custom-foo"]).toMatchObject({
      custom: true,
      models: [{ id: "model-a", provider: "custom-foo" }],
    });
    expect(models.resolveModelById("custom-foo/model-a").provider).toBe("custom-foo");
    expect(models.getChatModels()).toBe(registry);

    models.configure({ providerKeys: {}, customProviders: [] });

    expect(models.getProviderApiKey("deepseek")).toBeUndefined();
    expect(models.getSupportedProviders()["custom-foo"]).toBeUndefined();
    expect(() => models.resolveModelById("custom-foo/model-a")).toThrow(/Could not resolve model/);
  });
});
