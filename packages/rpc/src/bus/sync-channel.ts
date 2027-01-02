import type { SyncBusEvent } from "@spherse/contracts";
import { defineChannel } from "../registry/index.js";

export interface SyncBusSource {
  subscribe(projectId: string, listener: (event: SyncBusEvent) => void): () => void;
}

export interface SyncBusChannelConfig {
  syncBus: SyncBusSource;
}

export const busSyncChannel = defineChannel<SyncBusChannelConfig>({
  name: "bus-sync-channel",
  inject: ["project"],
  channel: "sync",
  attach: (ctx, config, emit) => {
    const projectId = ctx.project.projectId;
    return config.syncBus.subscribe(projectId, (event) => {
      emit({
        type: event.type,
        payload: event.payload,
      });
    });
  },
});
