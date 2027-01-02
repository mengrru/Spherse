import type {
  DataDeleteParams,
  DataFileParams,
  DataGetParams,
  DataMutateParams,
  DataQueryParams,
  DataQueryResult,
  DataReadParams,
  DataReadResult,
  DataSetParams,
  SpherseDataApi,
} from "../types.js";
import { call } from "./messaging.js";

type Params = Record<string, unknown>;

export const data: SpherseDataApi = {
  read: (params: DataReadParams & Params): Promise<DataReadResult> =>
    call<DataReadResult>("data.read", params),
  get: (params: DataGetParams & Params): Promise<unknown> => call("data.get", params),
  set: ((params: DataSetParams & Params) => call("data.set", params)) as SpherseDataApi["set"],
  delete: ((params: DataDeleteParams & Params) =>
    call("data.delete", params)) as SpherseDataApi["delete"],
  keys: (params: DataFileParams & Params): Promise<unknown> => call("data.keys", params),
  entries: (params: DataFileParams & Params): Promise<unknown> => call("data.entries", params),
  mutate: ((params: DataMutateParams & Params) =>
    call("data.mutate", params)) as SpherseDataApi["mutate"],
  query: (params: DataQueryParams & Params): Promise<DataQueryResult> =>
    call<DataQueryResult>("data.query", params),
};
