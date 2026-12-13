import type {
  ConfirmParams,
  CreateSessionParams,
  CreateSessionResult,
  DownloadFileParams,
  SendMessageParams,
  UploadFileParams,
  UploadFileResult,
} from "../types.js";
import { call, fire } from "./messaging.js";

type Params = Record<string, unknown>;
type PathLike = string | Params;

export type {
  ConfirmParams,
  CreateSessionParams,
  CreateSessionResult,
  DownloadFileParams,
  SendMessageParams,
  UploadFileParams,
  UploadFileResult,
};

const UPLOAD_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const CONFIRM_TIMEOUT_MS = 300_000;

const asPath = (value: PathLike): Params => (typeof value === "string" ? { path: value } : value);
const asUrl = (value: PathLike): Params => (typeof value === "string" ? { url: value } : value);
const asSession = (value: PathLike): Params =>
  typeof value === "string" ? { sessionId: value } : value;

export const clipboard = {
  writeText: (text: string): Promise<void> => call<void>("clipboard.writeText", { text }),
};

export const ui = {
  confirm: (params: ConfirmParams): Promise<boolean> =>
    call<boolean>("ui.confirm", params as Params, CONFIRM_TIMEOUT_MS),
};

export const actions = {
  createSession: (params: CreateSessionParams & Params): Promise<CreateSessionResult> =>
    call<CreateSessionResult>("createSession", params),
  sendMessage: (params: SendMessageParams & Params): Promise<void> =>
    call<void>("sendMessage", params),
  uploadFile: (params: UploadFileParams & Params): Promise<UploadFileResult> =>
    call<UploadFileResult>("uploadFile", params, UPLOAD_TIMEOUT_MS),
  download: (params: DownloadFileParams & Params): Promise<void> =>
    call<void>("downloadFile", params, DOWNLOAD_TIMEOUT_MS),
  openFile: (value: PathLike): void => fire("openFile", asPath(value)),
  openExternalLink: (value: PathLike): void => fire("openExternalLink", asUrl(value)),
  openSession: (value: PathLike): void => fire("openSession", asSession(value)),
  floatSession: (value: PathLike): void => fire("floatSession", asSession(value)),
  unfloatSession: (): void => fire("unfloatSession", {}),
  floatContent: (value: PathLike): void => fire("floatContent", asPath(value)),
  unfloatContent: (value: PathLike): void => fire("unfloatContent", asPath(value)),
  splitContent: (value: PathLike): void => fire("splitContent", asPath(value)),
  unsplitContent: (): void => fire("unsplitContent", {}),
  emitAgentTriggerEvent: (params: Params): void => fire("emitAgentTriggerEvent", params),
  toast: (params: Params): void => fire("showToast", params),
};
