import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RpcErrorCode,
  type SyncBusEvent,
  type SyncCycleResultContract,
  type SyncListCloudSpacesResponse,
  type SyncStatusSnapshotContract,
} from "@spherse/contracts";
import { busSyncChannel } from "../../bus/index.js";
import { RpcAppError } from "../../host/index.js";
import {
  syncAppGroup,
  syncProjectGroup,
  type SyncAppPort,
  type SyncProjectPort,
} from "../../methods/index.js";
import {
  assertDisjointMethodNames,
  attachAppRpc,
  attachProjectRpc,
  createRpcBusSource,
  projectMethodIndex,
} from "../../registry/index.js";
import {
  closeRealProject,
  inertHub,
  openRealProject,
  type RealProject,
} from "../registry-test-support.js";

const conn = { chatAttachment: () => undefined };

const SAMPLE_STATUS: SyncStatusSnapshotContract = {
  phase: "idle",
  cloudSpaceId: "11111111-1111-4111-8111-111111111111",
  cloudSpaceName: "Demo Space",
  role: "owner",
  lastSyncedRevision: 3,
  lastSyncedAt: 1_700_000_000_000,
  pendingConflicts: [],
  skippedOversized: [],
  quota: null,
  lastError: null,
};

const SAMPLE_CYCLE: SyncCycleResultContract = {
  pulled: ["notes/a.md"],
  pushed: ["notes/b.md"],
  deletedLocal: [],
  deletedRemote: [],
  conflicts: [],
  merged: [],
  headRevision: 3,
  skippedOversized: [],
};

describe("syncProjectGroup, syncAppGroup, and busSyncChannel", () => {
  const openProjects: RealProject[] = [];

  afterEach(async () => {
    for (const project of openProjects.splice(0)) {
      await closeRealProject(project);
    }
  });

  it("mounts disjoint project and app sync methods, validates contracts, and emits bus events", async () => {
    const project = await openRealProject();
    openProjects.push(project);
    const projectId = project.handle.project.projectId;

    const listeners = new Map<string, Set<(ev: SyncBusEvent) => void>>();
    const emitSync = (pid: string, ev: SyncBusEvent) => {
      for (const fn of listeners.get(pid) ?? []) fn(ev);
    };

    const syncPort: SyncProjectPort = {
      getStatus: vi.fn(async () => SAMPLE_STATUS),
      enable: vi.fn(async () => SAMPLE_CYCLE),
      bind: vi.fn(async () => SAMPLE_CYCLE),
      unbind: vi.fn(async () => undefined),
      deleteCloudSpace: vi.fn(async () => undefined),
      syncNow: vi.fn(async () => SAMPLE_CYCLE),
      resolveConflict: vi.fn(async () => ({
        resolved: true,
        status: SAMPLE_STATUS,
        result: SAMPLE_CYCLE,
      })),
    };

    const listRes: SyncListCloudSpacesResponse = {
      spaces: [],
      quota: {
        usedBytes: 0,
        maxUserBytes: 1_073_741_824,
        maxSpaceBytes: 524_288_000,
        maxFileBytes: 20_971_520,
        spaceCount: 0,
        maxSpacesPerUser: 20,
      },
      boundProjects: {},
    };
    const syncAppPort: SyncAppPort = {
      listCloudSpaces: vi.fn(async () => listRes),
      pullCloudSpace: vi.fn(async () => ({
        projectId,
        projectRoot: project.handle.project.rootPath,
        name: "Demo Space",
      })),
      onForegroundResume: vi.fn(async () => undefined),
    };

    const projectRpc = await attachProjectRpc(project.handle, {
      chatHub: inertHub,
      groups: [syncProjectGroup],
      channels: [busSyncChannel],
      config: {
        sync: syncPort,
        syncBus: {
          subscribe: (pid: string, listener: (ev: SyncBusEvent) => void) => {
            let set = listeners.get(pid);
            if (!set) {
              set = new Set();
              listeners.set(pid, set);
            }
            set.add(listener);
            return () => {
              set?.delete(listener);
            };
          },
        },
      },
    });
    const appRpc = await attachAppRpc(project.host.ctx, {
      groups: [syncAppGroup],
      config: { syncApp: syncAppPort },
    });

    assertDisjointMethodNames(appRpc.methods, projectMethodIndex([syncProjectGroup]));

    expect(await projectRpc.methods.get("sync.getStatus")!.handler({ projectId }, conn)).toEqual(
      SAMPLE_STATUS,
    );
    expect(
      await projectRpc.methods.get("sync.enable")!.handler({ projectId, spaceName: "Demo" }, conn),
    ).toEqual(SAMPLE_CYCLE);
    expect(
      await projectRpc.methods
        .get("sync.bind")!
        .handler({ projectId, cloudSpaceId: SAMPLE_STATUS.cloudSpaceId }, conn),
    ).toEqual(SAMPLE_CYCLE);
    expect(await projectRpc.methods.get("sync.syncNow")!.handler({ projectId }, conn)).toEqual(
      SAMPLE_CYCLE,
    );
    expect(
      await projectRpc.methods
        .get("sync.resolveConflict")!
        .handler({ projectId, canonicalPath: "notes/a.md", choice: "keep-local" }, conn),
    ).toMatchObject({ resolved: true, status: SAMPLE_STATUS });
    expect(await projectRpc.methods.get("sync.unbind")!.handler({ projectId }, conn)).toEqual({
      ok: true,
    });
    expect(
      await projectRpc.methods.get("sync.deleteCloudSpace")!.handler({ projectId }, conn),
    ).toEqual({ ok: true });

    expect(await appRpc.methods.get("sync.listCloudSpaces")!.handler({}, conn)).toEqual(listRes);
    expect(
      await appRpc.methods
        .get("sync.pullCloudSpace")!
        .handler({ cloudSpaceId: SAMPLE_STATUS.cloudSpaceId }, conn),
    ).toMatchObject({ projectId, name: "Demo Space" });
    expect(await appRpc.methods.get("sync.onForegroundResume")!.handler({}, conn)).toEqual({
      ok: true,
    });

    const bus = createRpcBusSource({
      appChannels: appRpc.channels,
      resolveProject: (id) => (id === projectId ? projectRpc : undefined),
    });
    const received: Array<{ type: string; payload: unknown }> = [];
    const { detach } = bus.attach(projectId, "sync", (ev) => received.push(ev));
    emitSync(projectId, { type: "status", payload: SAMPLE_STATUS });
    emitSync(projectId, {
      type: "pulled",
      payload: { paths: [".spherse/project.yaml"], headRevision: 4 },
    });
    expect(received).toEqual([
      { type: "status", payload: SAMPLE_STATUS },
      { type: "pulled", payload: { paths: [".spherse/project.yaml"], headRevision: 4 } },
    ]);
    detach();
  });

  it("maps cloud HTTP errors (401/403/404/409) to structured RpcAppError codes", async () => {
    const project = await openRealProject();
    openProjects.push(project);
    const projectId = project.handle.project.projectId;

    const httpErr = (status: number, code: string, message: string) =>
      Object.assign(new Error(message), { status, code });

    const syncPort: SyncProjectPort = {
      getStatus: async () => {
        throw httpErr(403, "forbidden", "Forbidden");
      },
      enable: async () => {
        throw httpErr(401, "unauthenticated", "Sign in required");
      },
      bind: async () => {
        throw httpErr(404, "space_not_found", "Space missing");
      },
      unbind: async () => undefined,
      deleteCloudSpace: async () => undefined,
      syncNow: async () => {
        throw httpErr(409, "revision_conflict", "Conflict");
      },
      resolveConflict: async () => ({ resolved: false, status: SAMPLE_STATUS }),
    };

    const projectRpc = await attachProjectRpc(project.handle, {
      chatHub: inertHub,
      groups: [syncProjectGroup],
      config: { sync: syncPort },
    });

    await expect(
      projectRpc.methods.get("sync.getStatus")!.handler({ projectId }, conn),
    ).rejects.toMatchObject({
      code: RpcErrorCode.AppAccessDenied,
      data: { code: "forbidden", status: 403 },
    });
    await expect(
      projectRpc.methods.get("sync.enable")!.handler({ projectId }, conn),
    ).rejects.toBeInstanceOf(RpcAppError);
    await expect(
      projectRpc.methods.get("sync.bind")!.handler({ projectId, cloudSpaceId: "s1" }, conn),
    ).rejects.toMatchObject({
      code: RpcErrorCode.AppNotFound,
      data: { code: "space_not_found", status: 404 },
    });
    await expect(
      projectRpc.methods.get("sync.syncNow")!.handler({ projectId }, conn),
    ).rejects.toMatchObject({
      code: RpcErrorCode.AppInvalidState,
      data: { code: "revision_conflict", status: 409 },
    });
  });
});
