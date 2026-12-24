import { RpcErrorCode } from "@spherse/contracts";
import { isRpcError } from "../lib/rpc/errors";
import type { ProjectRpcClient } from "../lib/rpc/typed";

export async function statProjectFile(
  rpc: ProjectRpcClient,
  path: string,
): Promise<boolean> {
  try {
    const info = await rpc.call("content.stat", { path });
    return Boolean(info && !info.isDirectory);
  } catch (err) {
    if (
      isRpcError(
        err,
        RpcErrorCode.AppNotFound,
        RpcErrorCode.AppAccessDenied,
        RpcErrorCode.InvalidParams,
      )
    ) {
      return false;
    }
    throw err;
  }
}
