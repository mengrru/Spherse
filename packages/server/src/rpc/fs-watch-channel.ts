import type { Context } from "@spherse/core";
import { RpcErrorCode } from "@spherse/contracts";
import { RpcAppError } from "@spherse/rpc/host";
import { defineChannel, type ChannelConfig, type RpcChannel } from "@spherse/rpc/registry";
import { acquireFsWatch, releaseFsWatch, releaseProjectWatch, type FsWatchListener } from "../bus/fs-watcher.js";

const fsWatchProvider = defineChannel({
  name: "rpc-fs-watch",
  inject: ["project"],
  channel: "fs-watch",
  attach: (ctx: Context, _config: ChannelConfig, emit) => {
    const { fsPort, projectId } = ctx.project;
    const listener: FsWatchListener = (_projectId, evt) =>
      emit({ type: "change", payload: { eventType: evt.eventType, path: evt.path } });
    const acquired = acquireFsWatch(fsPort, projectId, listener);
    if (!acquired.ok) {
      throw new RpcAppError(RpcErrorCode.AppNotFound, acquired.error.message);
    }
    return () => releaseFsWatch(projectId, listener);
  },
});

export const fsWatchChannel: RpcChannel<ChannelConfig> = {
  ...fsWatchProvider,
  apply(ctx: Context, config: ChannelConfig) {
    const { projectId } = ctx.project;
    ctx.effect(() => () => releaseProjectWatch(projectId));
    fsWatchProvider.apply(ctx, config);
  },
};
