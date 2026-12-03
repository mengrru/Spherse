import type { RpcLogger } from "@spherse/rpc/host";

function forward(output: (...args: unknown[]) => void) {
  const bound = output.bind(console);
  return (obj: unknown, msg?: string): void => {
    if (msg === undefined) bound(obj);
    else bound(obj, msg);
  };
}

export const consoleRpcLogger: RpcLogger = {
  debug() {},
  info: forward(console.info),
  warn: forward(console.warn),
  error: forward(console.error),
};
