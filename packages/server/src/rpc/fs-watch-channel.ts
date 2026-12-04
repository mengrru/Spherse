import { RpcErrorCode } from "@spherse/contracts";
import { RpcAppError } from "@spherse/rpc/host";
import { defineChannel } from "@spherse/rpc/registry";
import type { FsWatchListener } from "../bus/fs-watcher.js";

type FsWatchPool = Pick<typeof import("../bus/fs-watcher.js"), "acquireFsWatch" | "releaseFsWatch">;

export interface FsWatchChannelConfig {
  fsWatch: FsWatchPool;
}

export const fsWatchChannel = defineChannel<FsWatchChannelConfig>({
  name: "rpc-fs-watch",
  inject: ["project"],
  channel: "fs-watch",
  attach: (ctx, config, emit) => {
    const { fsPort, projectId } = ctx.project;
    return ctx.effect(() => {
      const listener: FsWatchListener = (_projectId, evt) =>
        emit({ type: "change", payload: { eventType: evt.eventType, path: evt.path } });
      const acquired = config.fsWatch.acquireFsWatch(fsPort, projectId, listener);
      if (!acquired.ok) {
        throw new RpcAppError(RpcErrorCode.AppNotFound, acquired.error.message);
      }
      return () => config.fsWatch.releaseFsWatch(projectId, listener);
    });
  },
});
