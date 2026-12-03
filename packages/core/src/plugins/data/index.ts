import { FIBER_STATE_CODE, type Component, type Context } from "../../cordis.js";
import type { AccessPolicyProvider } from "../../services/access/access-policy.js";
import { DataService } from "./data-service.js";
import { createMutateDataTool, createQueryDataTool, createReadDataTool } from "./tools.js";

export { createDataStore, type CreateDataStoreOptions } from "./data-store.js";
export type {
  DataStore,
  DataChangeEvent,
  DataOrigin,
  OutlineResult,
  ReadResult,
  QueryResult,
  MutateResult,
  WriteResult,
} from "./types.js";
export {
  VersionConflictError,
  ManifestStaleError,
  UnknownEntryError,
  DataValidationError,
  DataFileCorruptedError,
  ForbiddenKeyError,
} from "./types.js";
export { DataService };

async function startDataService(ctx: Context): Promise<DataService> {
  const fiber = ctx.use(DataService);
  await fiber;
  if (fiber.state !== FIBER_STATE_CODE.ACTIVE) {
    throw new Error(`component "${fiber.name}" is not ACTIVE after await`);
  }
  return fiber.ctx.data;
}

export const dataPlugin = {
  name: "data",
  inject: ["project", "access"],
  async apply(ctx: Context) {
    const data = await startDataService(ctx);
    const access = ctx.access;

    ctx.on("agent/tools", (scope, tools) => {
      const getPolicy: AccessPolicyProvider = () => access.forAgent(scope.profile);
      tools.push(
        createReadDataTool(data, getPolicy),
        createQueryDataTool(data, getPolicy),
        createMutateDataTool(data, getPolicy),
      );
    });
  },
} satisfies Component;
