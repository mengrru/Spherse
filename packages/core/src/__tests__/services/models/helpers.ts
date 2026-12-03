import { Context } from "../../../cordis.js";
import { ModelsService } from "../../../services/models/models-service.js";

export async function createModels(): Promise<ModelsService> {
  const app = new Context();
  const fiber = app.use(ModelsService);
  await fiber;
  return app.models;
}
