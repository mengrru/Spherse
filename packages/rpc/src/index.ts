export { RpcClient, RpcCallError } from "./client/client.js";
export type { RpcEventHandler, SubscribeOptions } from "./client/client.js";
export type { RpcCloseInfo, RpcCloseReason, RpcTransport } from "./client/transport.js";
export { TypedRpcClient, createTypedRpcClient, type RpcMethodMap } from "./client/typed-client.js";
export { classifyChatErrorMessage } from "./chat/classify-error-message.js";
