import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SyncListCloudSpacesResponse,
  SyncStatusSnapshotContract,
} from "@spherse/contracts";
import type { ProjectRpcClient } from "../../lib/rpc/typed";
import type { AuthHostApi } from "../../lib/host-bridge";
import { createMockHostBridge } from "../../test/host-bridge";
import { renderWithProviders } from "../../test/render";
import { DEFAULT_QUERY_RETRIES, queryClient } from "../../queries/client";
import { CloudSyncSettingsDialog } from "./CloudSyncSettingsDialog";

vi.mock("../../lib/use-connection", () => ({
  useGlobalRpc: () => mockGlobalRpc,
}));

const mockGlobalRpc = {
  call: vi.fn(),
};

function makeAuth(signedIn: boolean): AuthHostApi {
  const state = signedIn
    ? {
        status: "signed-in" as const,
        user: {
          id: "u1",
          email: "u@example.com",
          displayName: "Tester",
          avatarUrl: null,
          provider: "github" as const,
        },
      }
    : { status: "signed-out" as const };
  return {
    getAuthState: vi.fn(async () => state),
    refreshAuthState: vi.fn(async () => state),
    signInWithOAuth: vi.fn(),
    signOut: vi.fn(async () => {}),
    onAuthStateChange: vi.fn(() => () => {}),
    providers: ["github"],
    consumeCallbackNotice: () => null,
  };
}

describe("CloudSyncSettingsDialog", () => {
  beforeEach(() => {
    queryClient.clear();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    });
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
    queryClient.setDefaultOptions({
      queries: { retry: DEFAULT_QUERY_RETRIES, staleTime: Number.POSITIVE_INFINITY },
    });
    vi.clearAllMocks();
  });

  it("prompts to sign in when user is signed out", async () => {
    const rpc = {
      call: vi.fn(),
    } as unknown as ProjectRpcClient;

    renderWithProviders(
      <CloudSyncSettingsDialog projectId="p1" rpc={rpc} open={true} onOpenChange={vi.fn()} />,
      {
        bridge: createMockHostBridge({ surface: "browser", auth: makeAuth(false) }),
        queryClient,
      },
    );

    expect(await screen.findByText(/请先登录/)).toBeInTheDocument();
    expect(rpc.call).not.toHaveBeenCalled();
  });

  it("shows loading state while auth is pending and recovers from auth error on retry", async () => {
    const user = userEvent.setup();
    let rejectFirst!: (err: Error) => void;
    const getAuthState = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockResolvedValueOnce({ status: "signed-out" as const });

    const auth: AuthHostApi = {
      ...makeAuth(false),
      getAuthState,
    };

    renderWithProviders(
      <CloudSyncSettingsDialog
        projectId="p1"
        rpc={{ call: vi.fn() } as unknown as ProjectRpcClient}
        open={true}
        onOpenChange={vi.fn()}
      />,
      {
        bridge: createMockHostBridge({ surface: "browser", auth }),
        queryClient,
      },
    );

    expect(screen.getByText("正在加载云同步状态...")).toBeInTheDocument();
    rejectFirst(new Error("network down"));

    expect(await screen.findByText("无法检查登录状态，请检查网络后重试。")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText(/请先登录/)).toBeInTheDocument();
  });

  it("shows status load error and retries on click", async () => {
    const user = userEvent.setup();
    const rpcCall = vi
      .fn()
      .mockRejectedValueOnce(new Error("rpc failed"))
      .mockResolvedValueOnce({
        phase: "unbound",
        cloudSpaceId: null,
        cloudSpaceName: null,
        role: null,
        lastSyncedRevision: 0,
        lastSyncedAt: null,
        pendingConflicts: [],
        skippedOversized: [],
        quota: null,
        lastError: null,
      });

    mockGlobalRpc.call.mockResolvedValue({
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
    });

    renderWithProviders(
      <CloudSyncSettingsDialog
        projectId="p1"
        rpc={{ call: rpcCall } as unknown as ProjectRpcClient}
        open={true}
        onOpenChange={vi.fn()}
      />,
      {
        bridge: createMockHostBridge({ surface: "browser", auth: makeAuth(true) }),
        queryClient,
      },
    );

    expect(await screen.findByText("无法获取同步状态，请重试。")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(
      await screen.findByRole("button", { name: "开启云同步（新建云端空间）" }),
    ).toBeInTheDocument();
  });

  it("enables new cloud sync and binds existing unbound spaces when unbound", async () => {
    const user = userEvent.setup();
    const unboundStatus: SyncStatusSnapshotContract = {
      phase: "unbound",
      cloudSpaceId: null,
      cloudSpaceName: null,
      role: null,
      lastSyncedRevision: 0,
      lastSyncedAt: null,
      pendingConflicts: [],
      skippedOversized: [],
      quota: null,
      lastError: null,
    };
    const spacesResponse: SyncListCloudSpacesResponse = {
      spaces: [
        {
          id: "sp-existing",
          name: "Existing Cloud Space",
          role: "owner",
          headRevision: 3,
          storageBytes: 2048,
          activeFileCount: 4,
          createdAt: "2027-01-01T00:00:00Z",
          updatedAt: "2027-01-02T00:00:00Z",
        },
      ],
      quota: {
        usedBytes: 2048,
        maxUserBytes: 1_073_741_824,
        maxSpaceBytes: 524_288_000,
        maxFileBytes: 20_971_520,
        spaceCount: 1,
        maxSpacesPerUser: 20,
      },
      boundProjects: {},
    };

    mockGlobalRpc.call.mockResolvedValue(spacesResponse);
    const rpcCall = vi.fn(async (method: string) => {
      if (method === "sync.getStatus") return unboundStatus;
      return {
        pulled: [],
        pushed: [],
        deletedLocal: [],
        deletedRemote: [],
        conflicts: [],
        merged: [],
        headRevision: 1,
        skippedOversized: [],
      };
    });

    renderWithProviders(
      <CloudSyncSettingsDialog
        projectId="p1"
        rpc={{ call: rpcCall } as unknown as ProjectRpcClient}
        open={true}
        onOpenChange={vi.fn()}
      />,
      {
        bridge: createMockHostBridge({ surface: "browser", auth: makeAuth(true) }),
        queryClient,
      },
    );

    expect(await screen.findByText("Existing Cloud Space")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "开启云同步（新建云端空间）" }));
    await waitFor(() => {
      expect(rpcCall).toHaveBeenCalledWith("sync.enable", undefined);
    });

    await user.click(screen.getByRole("button", { name: "绑定并合并" }));
    await waitFor(() => {
      expect(rpcCall).toHaveBeenCalledWith("sync.bind", { cloudSpaceId: "sp-existing" });
    });
  });

  it("renders bound status, resolves conflicts updating DOM, lists oversized files, and confirms unbind/delete", async () => {
    const user = userEvent.setup();
    let currentStatus: SyncStatusSnapshotContract = {
      phase: "idle",
      cloudSpaceId: "sp-1",
      cloudSpaceName: "My Story Space",
      role: "owner",
      lastSyncedRevision: 5,
      lastSyncedAt: 1_700_000_000_000,
      pendingConflicts: [
        {
          canonicalPath: "notes/draft.md",
          conflictPath: "notes/draft.conflict-20270102-120000-ab12.md",
          detectedAt: 1_700_000_000_000,
        },
      ],
      skippedOversized: [{ path: "assets/movie.mp4", sizeBytes: 25 * 1024 * 1024 }],
      quota: {
        usedBytes: 1024 * 512,
        maxUserBytes: 1024 * 1024 * 1024,
        maxSpaceBytes: 500 * 1024 * 1024,
        maxFileBytes: 20 * 1024 * 1024,
        spaceCount: 1,
        maxSpacesPerUser: 20,
      },
      lastError: null,
    };

    const rpcCall = vi.fn(async (method: string) => {
      if (method === "sync.getStatus") return currentStatus;
      if (method === "sync.resolveConflict") {
        currentStatus = { ...currentStatus, pendingConflicts: [] };
        return {
          resolved: true,
          status: currentStatus,
        };
      }
      if (method === "sync.syncNow") {
        currentStatus = { ...currentStatus, lastSyncedRevision: 6 };
        return {
          pulled: [],
          pushed: [],
          deletedLocal: [],
          deletedRemote: [],
          conflicts: [],
          merged: [],
          headRevision: 6,
          skippedOversized: [],
        };
      }
      return { ok: true };
    });

    renderWithProviders(
      <CloudSyncSettingsDialog
        projectId="p1"
        rpc={{ call: rpcCall } as unknown as ProjectRpcClient}
        open={true}
        onOpenChange={vi.fn()}
      />,
      {
        bridge: createMockHostBridge({ surface: "browser", auth: makeAuth(true) }),
        queryClient,
      },
    );

    expect(await screen.findByText("My Story Space")).toBeInTheDocument();
    expect(screen.getByText("notes/draft.md")).toBeInTheDocument();
    expect(screen.getByText("assets/movie.mp4")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "保留本地" }));
    await waitFor(() => {
      expect(rpcCall).toHaveBeenCalledWith("sync.resolveConflict", {
        canonicalPath: "notes/draft.md",
        choice: "keep-local",
      });
      expect(screen.queryByText("notes/draft.md")).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "立即同步" }));
    await waitFor(() => {
      expect(rpcCall).toHaveBeenCalledWith("sync.syncNow");
    });

    await user.click(screen.getByRole("button", { name: "断开云同步" }));
    await user.click(screen.getByRole("button", { name: "确认" }));
    await waitFor(() => {
      expect(rpcCall).toHaveBeenCalledWith("sync.unbind");
    });

    await user.click(screen.getByRole("button", { name: "删除云端副本" }));
    await user.click(screen.getByRole("button", { name: "确认" }));
    await waitFor(() => {
      expect(rpcCall).toHaveBeenCalledWith("sync.deleteCloudSpace");
    });
  });

  it("disables sync button and shows notice for paused_deleted and paused_forbidden states", async () => {
    const pausedDeleted: SyncStatusSnapshotContract = {
      phase: "paused_deleted",
      cloudSpaceId: "sp-1",
      cloudSpaceName: "Gone Space",
      role: "owner",
      lastSyncedRevision: 2,
      lastSyncedAt: null,
      pendingConflicts: [],
      skippedOversized: [],
      quota: null,
      lastError: null,
    };

    renderWithProviders(
      <CloudSyncSettingsDialog
        projectId="p1"
        rpc={{ call: vi.fn(async () => pausedDeleted) } as unknown as ProjectRpcClient}
        open={true}
        onOpenChange={vi.fn()}
      />,
      {
        bridge: createMockHostBridge({ surface: "browser", auth: makeAuth(true) }),
        queryClient,
      },
    );

    expect(await screen.findByText(/云端空间已被删除/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "立即同步" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "删除云端副本" })).not.toBeInTheDocument();

    cleanup();
    queryClient.clear();

    const pausedForbidden: SyncStatusSnapshotContract = {
      ...pausedDeleted,
      phase: "paused_forbidden",
      role: "editor",
    };

    renderWithProviders(
      <CloudSyncSettingsDialog
        projectId="p1"
        rpc={{ call: vi.fn(async () => pausedForbidden) } as unknown as ProjectRpcClient}
        open={true}
        onOpenChange={vi.fn()}
      />,
      {
        bridge: createMockHostBridge({ surface: "browser", auth: makeAuth(true) }),
        queryClient,
      },
    );

    expect(await screen.findByText(/当前账号无权访问该云端空间/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "立即同步" })).toBeDisabled();
  });
});
