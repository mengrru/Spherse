import type { DataQueryParams, DataQueryResult } from "../types.js";
import { call } from "./messaging.js";

type Params = Record<string, unknown>;

export const data = {
  get: (params: Params): Promise<unknown> => call("data.get", params),
  set: (params: Params): Promise<unknown> => call("data.set", params),
  delete: (params: Params): Promise<unknown> => call("data.delete", params),
  keys: (params: Params): Promise<unknown> => call("data.keys", params),
  entries: (params: Params): Promise<unknown> => call("data.entries", params),
  mutate: (params: Params): Promise<unknown> => call("data.mutate", params),
  query: (params: DataQueryParams & Params): Promise<DataQueryResult> =>
    call<DataQueryResult>("data.query", params),
};
