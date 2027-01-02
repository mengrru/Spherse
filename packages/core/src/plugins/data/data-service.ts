import { Service, type Context } from "../../cordis.js";
import { loggerOf } from "../../logger.js";
import type { ProjectService } from "../../services/project/project-service.js";
import { createDataStore } from "./data-store.js";
import type {
  DataChangeEvent,
  DataOrigin,
  DataStore,
  MutateResult,
  OutlineResult,
  QueryResult,
  ReadResult,
  WriteResult,
} from "./types.js";

export class DataService extends Service implements DataStore {
  static inject = ["project"];

  private readonly store: DataStore;

  constructor(ctx: Context) {
    super(ctx, "data");
    const project: ProjectService = ctx.project;
    this.store = createDataStore({
      projectRoot: project.rootPath,
      fsPort: project.fsPort,
      fileWriteMutex: project.fileWriteMutex,
      logger: loggerOf(ctx),
    });
  }

  outline(file: string): Promise<OutlineResult> {
    return this.store.outline(file);
  }

  read(
    file: string,
    opts: { key?: string; path?: string; offset?: number; limit?: number; ifVersion?: string },
  ): Promise<ReadResult> {
    return this.store.read(file, opts);
  }

  query(
    file: string,
    name: string,
    params?: Record<string, unknown>,
    page?: { limit?: number; after?: string },
  ): Promise<QueryResult> {
    return this.store.query(file, name, params, page);
  }

  mutate(
    file: string,
    name: string,
    args: Record<string, unknown>,
    opts?: { idempotencyKey?: string; ifVersion?: string; origin?: DataOrigin },
  ): Promise<MutateResult> {
    return this.store.mutate(file, name, args, opts);
  }

  rawSet(file: string, key: string, value: unknown, opts?: { ifVersion?: string }): Promise<WriteResult> {
    return this.store.rawSet(file, key, value, opts);
  }

  rawDelete(file: string, key: string, opts?: { ifVersion?: string }): Promise<WriteResult> {
    return this.store.rawDelete(file, key, opts);
  }

  onChange(handler: (e: DataChangeEvent) => void): () => void {
    return this.store.onChange(handler);
  }
}

declare module "cordis" {
  interface Context {
    data: DataService;
  }
}
