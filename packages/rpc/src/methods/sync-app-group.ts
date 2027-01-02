import {
  parseContract,
  schemas,
  type SyncListCloudSpacesResponse,
  type SyncPullCloudSpaceResponse,
} from "@spherse/contracts";
import { defineAppGroup } from "../registry/index.js";
import { mapSyncErrorToRpc } from "./sync-project-group.js";

export interface SyncAppPort {
  listCloudSpaces(): Promise<SyncListCloudSpacesResponse>;
  pullCloudSpace(cloudSpaceId: string): Promise<SyncPullCloudSpaceResponse>;
  onForegroundResume(): Promise<void>;
}

export interface SyncAppGroupConfig {
  syncApp: SyncAppPort;
}

export const syncAppGroup = defineAppGroup<SyncAppGroupConfig>({
  name: "rpc-sync-app",
  methods: {
    "sync.listCloudSpaces": (_ctx, config) => async () => {
      try {
        return parseContract(
          schemas.syncListCloudSpacesResponse,
          await config.syncApp.listCloudSpaces(),
        );
      } catch (err) {
        mapSyncErrorToRpc(err);
      }
    },
    "sync.pullCloudSpace": (_ctx, config) => async (params) => {
      try {
        return parseContract(
          schemas.syncPullCloudSpaceResponse,
          await config.syncApp.pullCloudSpace(params.cloudSpaceId),
        );
      } catch (err) {
        mapSyncErrorToRpc(err);
      }
    },
    "sync.onForegroundResume": (_ctx, config) => async () => {
      try {
        await config.syncApp.onForegroundResume();
        return parseContract(schemas.okResponse, { ok: true });
      } catch (err) {
        mapSyncErrorToRpc(err);
      }
    },
  },
});
